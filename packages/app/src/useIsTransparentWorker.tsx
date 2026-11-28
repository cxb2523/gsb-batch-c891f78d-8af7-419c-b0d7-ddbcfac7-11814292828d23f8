import { isTransparent } from '@erase2d/fabric';
import { type FabricObject } from 'fabric';
import { useCallback, useEffect, useRef } from 'react';
import ViteWorker from '../worker?worker';

export type TransparencyWorkerFactory = () => Worker;

/**
 * Owns the transparency-detection worker for the lifetime of the component.
 *
 * - The worker is terminated on unmount and every in-flight check is aborted
 *   through the returned {@link AbortController}.
 * - A worker that was terminated (or failed) is recreated on the next check
 *   instead of every subsequent erase hanging forever.
 * - The returned checker accepts an {@link AbortSignal} so callers (the erase
 *   pipeline) can cancel stale checks when a new stroke starts or the tool
 *   changes.
 *
 * `createWorker` is injectable to keep the hook testable without a bundler;
 * the default uses the Vite `?worker` import.
 */
export function useIsTransparentWorker(
  createWorker: TransparencyWorkerFactory = () =>
    new ViteWorker({ name: '@erase2d/worker' })
) {
  const workerRef = useRef<Worker | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const worker = createWorker();
    workerRef.current = worker;
    return () => {
      // cancel anything still waiting on this worker before terminating it
      abortRef.current?.abort();
      abortRef.current = null;
      worker.terminate();
      workerRef.current = null;
    };
    // the factory is a defaulted module-level constructor: stable by design
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return useCallback(
    (target: FabricObject, signal?: AbortSignal, timeout?: number) => {
      let worker = workerRef.current;
      if (!worker) {
        // the previous worker was terminated/failed: recreate it lazily
        worker = createWorker();
        workerRef.current = worker;
      }
      // a single per-hook controller mirrors the worker's lifecycle so
      // unmount can abort checks whose own signal was not provided
      if (!abortRef.current || abortRef.current.signal.aborted) {
        abortRef.current = new AbortController();
      }
      const controller = abortRef.current;
      if (signal?.aborted) {
        // the abort event already happened: a listener would never fire
        controller.abort();
      } else {
        signal?.addEventListener('abort', () => controller.abort(), {
          once: true,
        });
      }
      return isTransparent(target, worker, {
        signal: controller.signal,
        timeout,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
}
