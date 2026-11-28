import { createCanvas as napiCreateCanvas } from '@napi-rs/canvas';
import { describe, expect, it, vi } from 'vitest';
import { encodeMp4, type AnyCanvas, type PipelineContext, type VideoPipeline } from './encode';
import { generateTimeline } from '../timeline';

const makeTimeline = (text = 'hello world') =>
  generateTimeline({ text, mode: 'normal', seed: 1, lang: 'en' });

const baseOpts = {
  width: 120,
  height: 120,
  watermark: 'test',
  fps: 10,
} as const;

/** Controllable fake pipeline: records calls and lets individual frames block or reject. */
class FakePipeline implements VideoPipeline {
  frames: Array<{ timestamp: number; duration: number }> = [];
  cancels = 0;
  finalizes = 0;
  /** Per-frame promise overrides; index i controls the i-th addFrame call. */
  frameBehaviors: Array<() => Promise<void>> = [];
  private finalizedBuffer = new ArrayBuffer(8);

  async addFrame(timestamp: number, duration: number): Promise<void> {
    if (this.cancels > 0) throw new Error('addFrame called after cancel');
    this.frames.push({ timestamp, duration });
    const behavior = this.frameBehaviors[this.frames.length - 1];
    if (behavior) await behavior();
  }

  async finalize(): Promise<ArrayBuffer> {
    this.finalizes += 1;
    return this.finalizedBuffer;
  }

  async cancel(): Promise<void> {
    // Mirrors the real pipeline: cancel is idempotent and always resolves.
    if (this.cancels > 0) return;
    this.cancels += 1;
  }
}

const install = (pipeline: FakePipeline) => {
  const createPipeline = vi.fn((_ctx: PipelineContext) => pipeline);
  const createCanvas = vi.fn((w: number, h: number): AnyCanvas =>
    napiCreateCanvas(w, h) as unknown as AnyCanvas,
  );
  return { createPipeline, createCanvas };
};

describe('encodeMp4 with an injected pipeline', () => {
  it('renders every frame, finalizes once and returns the muxed blob', async () => {
    const tl = makeTimeline();
    const pipeline = new FakePipeline();
    const { createPipeline, createCanvas } = install(pipeline);
    const onProgress = vi.fn();

    const blob = await encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas, onProgress });

    const frameCount = Math.ceil(tl.duration * baseOpts.fps);
    expect(pipeline.frames).toHaveLength(frameCount);
    expect(pipeline.frames[0]).toEqual({ timestamp: 0, duration: 1 / baseOpts.fps });
    expect(pipeline.finalizes).toBe(1);
    expect(pipeline.cancels).toBe(0);
    expect(blob.type).toBe('video/mp4');
    expect(blob.size).toBe(8);
    expect(onProgress).toHaveBeenLastCalledWith(1);
    expect(createPipeline).toHaveBeenCalledTimes(1);
  });

  it('abort before start rejects with AbortError and never builds a pipeline', async () => {
    const tl = makeTimeline();
    const pipeline = new FakePipeline();
    const { createPipeline, createCanvas } = install(pipeline);
    const signal = AbortSignal.abort();

    await expect(encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas, signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(createPipeline).not.toHaveBeenCalled();
    expect(pipeline.cancels).toBe(0);
  });

  it('abort between frames cancels the output, stops feeding frames and throws AbortError', async () => {
    const tl = makeTimeline('a fairly long message so there are many frames');
    const pipeline = new FakePipeline();
    const { createPipeline, createCanvas } = install(pipeline);
    const controller = new AbortController();
    const onProgress = vi.fn();

    // Cancel once the third frame has been accepted.
    pipeline.frameBehaviors = [
      async () => {},
      async () => {},
      async () => controller.abort(),
    ];

    await expect(
      encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas, signal: controller.signal, onProgress }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(pipeline.cancels).toBe(1); // resources released exactly once
    expect(pipeline.finalizes).toBe(0);
    const frameCount = Math.ceil(tl.duration * baseOpts.fps);
    expect(pipeline.frames.length).toBeLessThan(frameCount); // no more frames after the abort
    // Progress never jumped past the point at which the cancel happened.
    expect(Math.max(...onProgress.mock.calls.map(([f]) => f as number))).toBeLessThanOrEqual(
      pipeline.frames.length / frameCount,
    );
  });

  it('abort while a frame is awaited cancels immediately via the abort listener', async () => {
    const tl = makeTimeline('another long message with plenty of frames to encode here');
    const pipeline = new FakePipeline();
    const { createPipeline, createCanvas } = install(pipeline);
    const controller = new AbortController();

    // The first frame blocks on encoder backpressure; abort fires while it is still pending,
    // then the backpressure promise resolves on its own.
    let canceledBeforeFrameResolved = false;
    pipeline.frameBehaviors = [
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            controller.abort();
            canceledBeforeFrameResolved = pipeline.cancels > 0;
            resolve();
          }, 0);
        }),
    ];

    const promise = encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas, signal: controller.signal });
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });

    expect(canceledBeforeFrameResolved).toBe(true); // listener released resources without waiting
    expect(pipeline.cancels).toBe(1);
    expect(pipeline.frames).toHaveLength(1); // loop never fed another frame after the abort
    expect(pipeline.finalizes).toBe(0);
  });

  it('an encoder error cancels the pipeline and the original error is rethrown', async () => {
    const tl = makeTimeline();
    const pipeline = new FakePipeline();
    const failure = new Error('encoder exploded');
    pipeline.frameBehaviors = [async () => {}, async () => Promise.reject(failure)];
    const { createPipeline, createCanvas } = install(pipeline);

    await expect(encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas })).rejects.toBe(failure);
    expect(pipeline.cancels).toBe(1);
    expect(pipeline.finalizes).toBe(0);
  });

  it('a render error cancels the pipeline before any frame is enqueued', async () => {
    const tl = makeTimeline();
    const pipeline = new FakePipeline();
    const { createPipeline } = install(pipeline);
    const brokenCanvas = {
      width: baseOpts.width,
      height: baseOpts.height,
      getContext: () => {
        throw new Error('context lost');
      },
    };

    await expect(
      encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas: () => brokenCanvas }),
    ).rejects.toThrow('context lost');
    expect(createPipeline).not.toHaveBeenCalled();
    expect(pipeline.cancels).toBe(0);
    expect(pipeline.frames).toHaveLength(0);
  });

  it('cancel is idempotent: an abort followed by a finalize rejection still releases once', async () => {
    const tl = makeTimeline();
    const pipeline = new FakePipeline();
    const controller = new AbortController();
    pipeline.frameBehaviors = [
      async () => controller.abort(),
      async () => {
        throw new Error('must never be reached');
      },
    ];
    const { createPipeline, createCanvas } = install(pipeline);

    await expect(
      encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(pipeline.cancels).toBe(1);
  });

  it('an empty finalized result is an error and the pipeline is still canceled', async () => {
    const tl = makeTimeline();
    const pipeline = new FakePipeline();
    pipeline.finalize = async () => null as unknown as ArrayBuffer;
    const { createPipeline, createCanvas } = install(pipeline);

    await expect(encodeMp4(tl, { ...baseOpts, createPipeline, createCanvas })).rejects.toThrow(
      'Encoding produced an empty result',
    );
    expect(pipeline.cancels).toBe(1);
  });

  it('a fresh run after cancellation starts with its own pipeline and succeeds', async () => {
    const tl = makeTimeline('retry me please');
    const first = new FakePipeline();
    const controller = new AbortController();
    first.frameBehaviors = [async () => controller.abort()];
    const seams1 = install(first);

    await expect(
      encodeMp4(tl, { ...baseOpts, ...seams1, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(first.cancels).toBe(1);

    // Retry with a brand-new pipeline and a live signal.
    const second = new FakePipeline();
    const seams2 = install(second);
    const blob = await encodeMp4(tl, { ...baseOpts, ...seams2 });

    expect(second.cancels).toBe(0);
    expect(second.finalizes).toBe(1);
    expect(second.frames).toHaveLength(Math.ceil(tl.duration * baseOpts.fps));
    expect(blob.size).toBe(8);
  });

  it('releases the canvas backing store after both successful and canceled runs', async () => {
    const tl = makeTimeline();

    const okCanvas = napiCreateCanvas(baseOpts.width, baseOpts.height) as unknown as AnyCanvas & {
      close: ReturnType<typeof vi.fn>;
    };
    okCanvas.close = vi.fn();
    const okPipeline = new FakePipeline();
    await encodeMp4(tl, {
      ...baseOpts,
      createPipeline: () => okPipeline,
      createCanvas: () => okCanvas,
    });
    expect(okCanvas.close).toHaveBeenCalledTimes(1);

    const canceledCanvas = napiCreateCanvas(baseOpts.width, baseOpts.height) as unknown as AnyCanvas & {
      close: ReturnType<typeof vi.fn>;
    };
    canceledCanvas.close = vi.fn();
    const canceledPipeline = new FakePipeline();
    const controller = new AbortController();
    canceledPipeline.frameBehaviors = [async () => controller.abort()];
    await expect(
      encodeMp4(tl, {
        ...baseOpts,
        createPipeline: () => canceledPipeline,
        createCanvas: () => canceledCanvas,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(canceledCanvas.close).toHaveBeenCalledTimes(1);
  });
});
