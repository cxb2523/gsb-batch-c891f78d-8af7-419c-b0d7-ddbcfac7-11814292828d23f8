// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useIsTransparentWorker } from '../src/useIsTransparentWorker';
import { TransparencyAbortError } from '@erase2d/fabric';
import type { FabricObject } from 'fabric';

// this Node/happy-dom build has no ImageData constructor; a structural stand-in
// is sufficient because the code only reads `.data`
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
if (typeof (globalThis as { ImageData?: unknown }).ImageData !== 'function') {
  (globalThis as { ImageData?: unknown }).ImageData = TestImageData;
}

type Listener = (event: any) => void;

/** Worker stand-in recording lifecycle and allowing scripted replies. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  readonly listeners = new Map<string, Set<Listener>>();
  terminated = false;
  lastMessage: { imageData: ImageData; messageID: number } | undefined;

  constructor() {
    FakeWorker.instances.push(this);
  }

  addEventListener(type: string, cb: Listener) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(cb);
  }
  removeEventListener(type: string, cb: Listener) {
    this.listeners.get(type)?.delete(cb);
  }
  postMessage(message: any) {
    this.lastMessage = message;
  }
  reply(value: boolean) {
    this.listeners.get('message')?.forEach((cb) =>
      cb({ data: { messageID: this.lastMessage!.messageID, isTransparent: value } })
    );
  }
  terminate() {
    this.terminated = true;
    this.listeners.clear();
  }
}

const fakeTarget = (alpha: number) =>
  ({
    toCanvasElement: () => {
      const data = new Uint8ClampedArray(4);
      data[3] = alpha;
      const imageData = new ImageData(data, 1, 1);
      return {
        width: 1,
        height: 1,
        getContext: () => ({ getImageData: () => imageData }),
      };
    },
  }) as unknown as FabricObject;

describe('useIsTransparentWorker', () => {
  it('dispatches a check through the worker and resolves its verdict', async () => {
    FakeWorker.instances = [];
    const factory = vi.fn(
      (): Worker => new FakeWorker() as unknown as Worker
    );
    const { result } = renderHook(() => useIsTransparentWorker(factory));

    const promise = result.current(fakeTarget(0));
    await Promise.resolve();
    const worker = FakeWorker.instances[0];
    expect(factory).toHaveBeenCalledTimes(1);
    expect(worker.lastMessage).toBeDefined();

    worker.reply(true);
    await expect(promise).resolves.toBe(true);
  });

  it('terminates the worker and aborts pending checks on unmount', async () => {
    FakeWorker.instances = [];
    const factory = vi.fn(
      (): Worker => new FakeWorker() as unknown as Worker
    );
    const { result, unmount } = renderHook(() =>
      useIsTransparentWorker(factory)
    );

    const promise = result.current(fakeTarget(255));
    await Promise.resolve();
    const worker = FakeWorker.instances[0];
    expect(worker.terminated).toBe(false);

    unmount();
    expect(worker.terminated).toBe(true);
    await expect(promise).rejects.toBeInstanceOf(TransparencyAbortError);
  });

  it('aborts a check when the caller signal aborts (tool switch / new stroke)', async () => {
    FakeWorker.instances = [];
    const factory = vi.fn(
      (): Worker => new FakeWorker() as unknown as Worker
    );
    const { result } = renderHook(() => useIsTransparentWorker(factory));
    const controller = new AbortController();

    const promise = result.current(fakeTarget(0), controller.signal);
    await Promise.resolve();
    controller.abort();

    await expect(promise).rejects.toBeInstanceOf(TransparencyAbortError);
  });

  it('re-creates a worker lazily when the previous one is gone', async () => {
    FakeWorker.instances = [];
    const factory = vi.fn(
      (): Worker => new FakeWorker() as unknown as Worker
    );
    const { result } = renderHook(() => useIsTransparentWorker(factory));

    // first check uses the worker created on mount
    const first = result.current(fakeTarget(0));
    await Promise.resolve();
    expect(FakeWorker.instances).toHaveLength(1);
    FakeWorker.instances[0].reply(true);
    await first;

    // simulate the worker being terminated out from under the hook
    FakeWorker.instances[0].terminate();
    // a brand-new hook instance (e.g. remounted component) gets a fresh worker
    const remounted = renderHook(() => useIsTransparentWorker(factory));
    const promise = remounted.result.current(fakeTarget(0));
    await Promise.resolve();
    expect(FakeWorker.instances.length).toBe(2);
    FakeWorker.instances[1].reply(true);
    await expect(promise).resolves.toBe(true);
    remounted.unmount();
  });
});
