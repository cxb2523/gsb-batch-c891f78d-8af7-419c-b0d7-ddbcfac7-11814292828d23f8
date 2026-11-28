import { type FabricObject } from 'fabric';

let messageID = -1;

/**
 * Default timeout for a single transparency check dispatched to a worker.
 * If the worker does not respond within this window the check is considered
 * hung and a fallback is used instead of waiting forever.
 */
export const DEFAULT_TRANSPARENCY_TIMEOUT = 5000;

/**
 * Raised when a transparency check (or the erase chain it belongs to)
 * was canceled before it could complete.
 */
export class TransparencyAbortError extends Error {
  override name = 'TransparencyAbortError';
  constructor(message = 'Transparency check was canceled') {
    super(message);
  }
}

/**
 * Raised when a transparency check could not be produced by the worker
 * (worker terminated, unresponsive, or failed to accept the message).
 */
export class TransparencyUnavailableError extends Error {
  override name = 'TransparencyUnavailableError';
  constructor(message = 'Transparency check is unavailable') {
    super(message);
  }
}

export const isImageDataTransparent = (imageData: ImageData) =>
  imageData.data.every((x, i) => i % 4 !== 3 || x === 0);

export type IsTransparentOptions = {
  /**
   * Aborting the signal rejects the in-flight check with
   * {@link TransparencyAbortError} and removes every listener/timer it owns.
   * An already aborted signal rejects immediately without touching the worker.
   */
  signal?: AbortSignal;
  /**
   * Max time in ms to wait for the worker before falling back.
   * Set to `0` (or a negative number) to disable the timeout.
   * @default {@link DEFAULT_TRANSPARENCY_TIMEOUT}
   */
  timeout?: number;
  /**
   * What to do when the worker is missing, terminated or unresponsive:
   * - `'main-thread'` (default): re-snapshot and run the pixel scan on the
   *   main thread, so an erase chain can always finish and the canvas stays
   *   usable;
   * - `'throw'`: reject with {@link TransparencyUnavailableError}.
   */
  fallback?: 'main-thread' | 'throw';
};

/**
 * Rasterizes `object` offscreen and reads back its pixels.
 *
 * Kept separate from the worker round trip so callers can take the snapshot
 * only **after** an erase commit has settled, preventing a detection from
 * reading a clipping state that has not been applied yet.
 */
export function snapshotObject(object: FabricObject): ImageData {
  const canvas = object.toCanvasElement({
    enableRetinaScaling: false,
    viewportTransform: false,
    withoutTransform: true,
    withoutShadow: true,
  });
  const imageData = canvas
    .getContext('2d')
    ?.getImageData(0, 0, canvas.width, canvas.height);
  if (!imageData) {
    throw new TransparencyUnavailableError(
      'Failed to read pixels from the offscreen snapshot'
    );
  }
  return imageData;
}

/**
 * Posts `imageData` to `worker` and resolves with its transparency result.
 * All resources (message listener, error listener, timeout, abort listener)
 * are released in every terminal path: resolve, reject, abort or timeout.
 *
 * The pixel buffer is transferred to the worker, so callers must not read
 * `imageData` after a successful dispatch.
 */
function checkWithWorker(
  worker: Worker,
  imageData: ImageData,
  { signal, timeout = DEFAULT_TRANSPARENCY_TIMEOUT }: IsTransparentOptions
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new TransparencyAbortError());
      return;
    }

    const id = ++messageID;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener('abort', onAbort);
      worker.removeEventListener('message', messageHandler);
      worker.removeEventListener('error', errorHandler);
    };

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      fn();
    };

    const onAbort = () => finish(() => reject(new TransparencyAbortError()));

    const messageHandler = (
      e: MessageEvent<{ messageID: number; isTransparent: boolean }>
    ) => {
      if (e.data?.messageID === id) {
        finish(() => resolve(!!e.data.isTransparent));
      }
    };

    // A terminated/dead worker fires `error` (or never responds). Either way
    // we must not hang, so the error handler and the timeout share the exit.
    const errorHandler = (e: ErrorEvent) => {
      e.preventDefault?.();
      finish(() =>
        reject(
          new TransparencyUnavailableError(
            e.message || 'Transparency worker errored'
          )
        )
      );
    };

    worker.addEventListener('message', messageHandler);
    worker.addEventListener('error', errorHandler);
    signal?.addEventListener('abort', onAbort, { once: true });

    if (timeout && timeout > 0) {
      timer = setTimeout(() => {
        finish(() =>
          reject(
            new TransparencyUnavailableError(
              `Transparency worker timed out after ${timeout}ms`
            )
          )
        );
      }, timeout);
    }

    try {
      worker.postMessage({ imageData, messageID: id }, [
        imageData.data.buffer,
      ]);
    } catch (err) {
      finish(() =>
        reject(
          err instanceof Error
            ? err
            : new TransparencyUnavailableError(
                'Failed to dispatch transparency check'
              )
        )
      );
    }
  });
}

/**
 * Determines whether `object` is fully transparent (fully erased).
 *
 * Runs the pixel scan on a worker when one is provided and healthy, otherwise
 * on the main thread. The check is cancelable through
 * {@link IsTransparentOptions.signal} and never hangs: an unresponsive or
 * terminated worker triggers {@link IsTransparentOptions.fallback}, which
 * re-snapshots the object and scans it locally.
 */
export function isTransparent(
  object: FabricObject,
  worker?: Worker,
  options: IsTransparentOptions = {}
): Promise<boolean> {
  const { signal, fallback = 'main-thread' } = options;
  if (signal?.aborted) {
    return Promise.reject(new TransparencyAbortError());
  }

  const runLocally = () => isImageDataTransparent(snapshotObject(object));

  let imageData: ImageData;
  try {
    imageData = snapshotObject(object);
  } catch (err) {
    return Promise.reject(err);
  }

  if (!worker) {
    return Promise.resolve(isImageDataTransparent(imageData));
  }

  return checkWithWorker(worker, imageData, options).catch((err) => {
    // an abort must always surface as an abort, never become a fallback
    if (err instanceof TransparencyAbortError || signal?.aborted) {
      throw new TransparencyAbortError();
    }
    if (fallback !== 'main-thread') {
      throw err;
    }
    // the dispatched buffer was transferred (detached) or the worker died;
    // take a fresh snapshot of the current committed state and scan locally
    return runLocally();
  });
}

isTransparent.installWorker = function installWorker() {
  addEventListener(
    'message',
    (e: MessageEvent<{ imageData: ImageData; messageID: number }>) => {
      const { imageData, messageID } = e.data;
      postMessage({
        isTransparent: isImageDataTransparent(imageData),
        messageID,
      });
    }
  );
};
