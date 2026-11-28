// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRANSPARENCY_TIMEOUT,
  isImageDataTransparent,
  isTransparent,
  snapshotObject,
  TransparencyAbortError,
  TransparencyUnavailableError,
} from '../src/isTransparent.js';
import type { FabricObject } from 'fabric';

/**
 * Neither this Node build nor this happy-dom build expose an `ImageData`
 * constructor. The code under test only relies on `.data` (a typed array),
 * so a structural stand-in is enough.
 */
class TestImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(data: Uint8ClampedArray, width: number, height?: number) {
    this.data = data;
    this.width = width;
    this.height = height ?? data.length / 4 / width;
  }
}
if (
  typeof (globalThis as { ImageData?: unknown }).ImageData !== 'function'
) {
  (globalThis as { ImageData?: unknown }).ImageData = TestImageData;
}

/** fully transparent 2x2 image (alpha 0 everywhere) */
const transparentImage = () =>
  new ImageData(new Uint8ClampedArray(2 * 2 * 4), 2, 2);

/** 2x2 image with one opaque pixel (alpha 255) */
const opaqueImage = () => {
  const data = new Uint8ClampedArray(2 * 2 * 4);
  data[3] = 255;
  return new ImageData(data, 2, 2);
};

function fakeObject(imageFactory: () => ImageData) {
  let snapshots = 0;
  const object = {
    get snapshotCount() {
      return snapshots;
    },
    toCanvasElement() {
      snapshots++;
      const imageData = imageFactory();
      return {
        width: imageData.width,
        height: imageData.height,
        getContext: () => ({
          getImageData: () => imageData,
        }),
      };
    },
  };
  return object as unknown as FabricObject & { snapshotCount: number };
}

type Listener = (event: any) => void;

/** Deterministic Worker stand-in with controllable replies/errors. */
class FakeWorker {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly posted: { imageData: ImageData; messageID: number }[] = [];
  terminated = false;
  postMessageThrows: Error | null = null;

  addEventListener(type: string, cb: Listener) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(cb);
  }

  removeEventListener(type: string, cb: Listener) {
    this.listeners.get(type)?.delete(cb);
  }

  postMessage(message: any, transfer?: Transferable[]) {
    if (this.postMessageThrows) {
      throw this.postMessageThrows;
    }
    // emulate the transfer: detach the buffer like a real Worker would
    if (transfer?.length) {
      structuredClone(message, { transfer });
    }
    this.posted.push(message);
  }

  reply(messageID: number, value: boolean) {
    this.listeners.get('message')?.forEach((cb) =>
      cb({ data: { messageID, isTransparent: value } })
    );
  }

  fail(message = 'boom') {
    this.listeners
      .get('error')
      ?.forEach((cb) => cb({ message, preventDefault() {} }));
  }

  terminate() {
    this.terminated = true;
    this.listeners.clear();
  }
}

describe('isImageDataTransparent', () => {
  it('detects fully transparent and partially opaque images', () => {
    expect(isImageDataTransparent(transparentImage())).toBe(true);
    expect(isImageDataTransparent(opaqueImage())).toBe(false);
  });
});

describe('snapshotObject', () => {
  it('rasterizes via toCanvasElement and reads pixels', () => {
    const object = fakeObject(opaqueImage);
    const data = snapshotObject(object);
    expect(data.data[3]).toBe(255);
    expect(object.snapshotCount).toBe(1);
  });

  it('throws TransparencyUnavailableError when pixels cannot be read', () => {
    const object = {
      toCanvasElement: () => ({ getContext: () => null }),
    } as unknown as FabricObject;
    expect(() => snapshotObject(object)).toThrow(TransparencyUnavailableError);
  });
});

describe('isTransparent without a worker', () => {
  it('scans on the main thread', async () => {
    await expect(
      isTransparent(fakeObject(transparentImage))
    ).resolves.toBe(true);
    await expect(isTransparent(fakeObject(opaqueImage))).resolves.toBe(false);
  });
});

describe('isTransparent with a worker', () => {
  it('posts the snapshot and resolves with the worker verdict', async () => {
    const worker = new FakeWorker();
    const object = fakeObject(transparentImage);
    const promise = isTransparent(object, worker as unknown as Worker);
    await Promise.resolve();
    expect(worker.posted).toHaveLength(1);
    const { messageID, imageData } = worker.posted[0];
    // buffer was transferred and is now detached on the main thread
    expect(imageData.data.buffer.byteLength).toBe(0);
    worker.reply(messageID, true);
    await expect(promise).resolves.toBe(true);
    // listener cleaned up after settling
    expect(worker.listeners.get('message')?.size ?? 0).toBe(0);
  });

  it('ignores replies belonging to other messages', async () => {
    const worker = new FakeWorker();
    const promise = isTransparent(
      fakeObject(transparentImage),
      worker as unknown as Worker
    );
    await Promise.resolve();
    const id = worker.posted[0].messageID;
    worker.reply(id + 999, false); // stale/foreign id
    worker.reply(id, true);
    await expect(promise).resolves.toBe(true);
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const worker = new FakeWorker();
    const controller = new AbortController();
    controller.abort();
    await expect(
      isTransparent(fakeObject(opaqueImage), worker as unknown as Worker, {
        signal: controller.signal,
      })
    ).rejects.toBeInstanceOf(TransparencyAbortError);
    expect(worker.posted).toHaveLength(0);
  });

  it('aborting mid-flight rejects and removes all listeners/timers', async () => {
    const worker = new FakeWorker();
    const controller = new AbortController();
    const promise = isTransparent(
      fakeObject(opaqueImage),
      worker as unknown as Worker,
      { signal: controller.signal, timeout: 0 }
    );
    await Promise.resolve();
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(TransparencyAbortError);
    expect(worker.listeners.get('message')?.size ?? 0).toBe(0);
    // a late worker reply must not resurrect the check
    worker.reply(worker.posted[0].messageID, true);
  });

  it('falls back to a fresh main-thread snapshot when the worker errors', async () => {
    const worker = new FakeWorker();
    const object = fakeObject(opaqueImage);
    const promise = isTransparent(object, worker as unknown as Worker, {
      timeout: 0,
    });
    await Promise.resolve();
    expect(object.snapshotCount).toBe(1);
    worker.fail();
    await expect(promise).resolves.toBe(false);
    // fallback re-snapshotted because the first buffer was transferred
    expect(object.snapshotCount).toBe(2);
  });

  it('falls back to the main thread when the worker times out', async () => {
    const worker = new FakeWorker();
    const object = fakeObject(transparentImage);
    const start = Date.now();
    await expect(
      isTransparent(object, worker as unknown as Worker, { timeout: 60 })
    ).resolves.toBe(true);
    expect(Date.now() - start).toBeGreaterThanOrEqual(50);
    expect(object.snapshotCount).toBe(2);
  });

  it("with fallback 'throw' a timeout rejects instead of hanging", async () => {
    const worker = new FakeWorker();
    await expect(
      isTransparent(fakeObject(opaqueImage), worker as unknown as Worker, {
        timeout: 40,
        fallback: 'throw',
      })
    ).rejects.toBeInstanceOf(TransparencyUnavailableError);
  });

  it('an abort is never converted into a fallback', async () => {
    const worker = new FakeWorker();
    const controller = new AbortController();
    const promise = isTransparent(
      fakeObject(opaqueImage),
      worker as unknown as Worker,
      { signal: controller.signal, timeout: 0, fallback: 'main-thread' }
    );
    await Promise.resolve();
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(TransparencyAbortError);
  });

  it('recovers when postMessage itself throws (e.g. terminated worker)', async () => {
    const worker = new FakeWorker();
    worker.postMessageThrows = new Error('worker terminated');
    await expect(
      isTransparent(fakeObject(opaqueImage), worker as unknown as Worker, {
        timeout: 0,
      })
    ).resolves.toBe(false);
  });

  it('exposes a sane default timeout constant', () => {
    expect(DEFAULT_TRANSPARENCY_TIMEOUT).toBeGreaterThan(0);
  });
});

describe('isTransparent worker handler contract (installWorker shape)', () => {
  it('the module still exports installWorker', () => {
    expect(typeof isTransparent.installWorker).toBe('function');
  });
});
