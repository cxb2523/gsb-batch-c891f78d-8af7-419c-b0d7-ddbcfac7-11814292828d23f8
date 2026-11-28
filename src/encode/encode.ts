import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_MEDIUM,
  canEncodeVideo,
} from 'mediabunny';
import { clearWrapCache, renderFrame, type RenderOptions } from '../render/renderFrame';
import type { Timeline } from '../timeline';
import { UnsupportedError } from './errors';

export { UnsupportedError };

/**
 * The encoder pipeline encodeMp4 drives. The real implementation wraps a Mediabunny
 * {@link Output}; tests inject a fake one to exercise cancellation without WebCodecs.
 */
export interface VideoPipeline {
  /** Enqueues one rendered frame. Must reject once the pipeline has been canceled. */
  addFrame(timestamp: number, duration: number): Promise<void>;
  /** Finishes the file and resolves with the muxed bytes. */
  finalize(): Promise<ArrayBuffer>;
  /**
   * Releases every held resource (encoder, muxer, targets). Must be idempotent and never throw:
   * it is the cleanup path for cancellation *and* for failures elsewhere in the run.
   */
  cancel(): Promise<void>;
}

export interface PipelineContext {
  width: number;
  height: number;
  fps: number;
  canvas: AnyCanvas;
}

export type PipelineFactory = (ctx: PipelineContext) => Promise<VideoPipeline> | VideoPipeline;

/** Minimal structural canvas type so the factory seam also accepts Node canvases (@napi-rs/canvas). */
export interface AnyCanvas {
  width: number;
  height: number;
  getContext(type: '2d'): unknown;
}

export interface EncodeOptions extends RenderOptions {
  fps: number;
  onProgress?: (fraction: number) => void;
  /** Cancels rendering (the Cancel button): releases the encoder and throws AbortError. */
  signal?: AbortSignal;
  /** Test seam: replace the Mediabunny pipeline (skips the WebCodecs capability check). */
  createPipeline?: PipelineFactory;
  /** Test seam: provide the canvas (e.g. a @napi-rs/canvas instance under Node). */
  createCanvas?: (width: number, height: number) => AnyCanvas;
}

/** Whether the device has a WebCodecs H.264 encoder for this size. */
export async function canEncodeMp4(width: number, height: number): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  return canEncodeVideo('avc', { width, height, quality: QUALITY_MEDIUM });
}

const abortError = () => new DOMException('Render cancelled', 'AbortError');

/**
 * Deterministic frame-by-frame render → H.264 → MP4.
 * Frames are streamed into the encoder and never accumulated in memory (important on iOS Safari).
 *
 * Cleanup contract: on success the output is finalized; on abort or any encoder error it is
 * canceled and its resources are released. After cancellation no further frames are sent to the
 * encoder and the promise rejects with an `AbortError` DOMException.
 * TODO: captureStream + MediaRecorder fallback for devices without WebCodecs.
 */
export async function encodeMp4(timeline: Timeline, opts: EncodeOptions): Promise<Blob> {
  const { width, height, fps, onProgress, signal } = opts;
  if (signal?.aborted) throw abortError();

  // The wrap cache is keyed by font/width/text: start each video with a clean one so repeated
  // generations for different texts cannot grow it without bound.
  clearWrapCache();

  const injected = !!opts.createPipeline;
  if (!injected && !(await canEncodeMp4(width, height))) {
    throw new UnsupportedError('H.264 encoding is not supported');
  }

  const canvas = (opts.createCanvas ?? defaultCreateCanvas)(width, height);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new UnsupportedError('Canvas 2D is not available');

  const createPipeline = opts.createPipeline ?? defaultPipelineFactory;
  const pipeline = await createPipeline({ width, height, fps, canvas });

  // An abort arriving while we are awaiting encoder backpressure or finalization must release the
  // pipeline immediately instead of waiting for the current frame to finish encoding.
  const onAbort = () => {
    void pipeline.cancel(); // idempotent; the catch path below will await the same promise
  };
  signal?.addEventListener('abort', onAbort);

  try {
    const frameCount = Math.ceil(timeline.duration * fps);
    const dt = 1 / fps;
    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw abortError();
      const t = i * dt;
      renderFrame(ctx, timeline, t, opts);
      await pipeline.addFrame(t, dt); // awaiting respects encoder backpressure
      // The abort listener may have canceled the pipeline during the await above: never feed it again.
      if (signal?.aborted) throw abortError();
      onProgress?.((i + 1) / frameCount);
    }

    if (signal?.aborted) throw abortError();
    const buffer = await pipeline.finalize();
    if (signal?.aborted) throw abortError(); // finalized late, after a cancel — discard the result
    if (!buffer) throw new Error('Encoding produced an empty result');
    return new Blob([buffer], { type: 'video/mp4' });
  } catch (err) {
    if (signal?.aborted) {
      // Covers aborts that surfaced as encoder rejections too: cancel is idempotent.
      await pipeline.cancel();
      throw abortError();
    }
    await pipeline.cancel(); // encoder/render error: release before surfacing the real failure
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    releaseCanvas(canvas);
  }
}

/** Mediabunny-backed pipeline: one Output + CanvasSource, closed out exactly once. */
class MediabunnyPipeline implements VideoPipeline {
  private readonly output: Output;
  private readonly source: CanvasSource;
  private readonly target: BufferTarget;
  private cancelPromise: Promise<void> | null = null;

  constructor(canvas: AnyCanvas, fps: number) {
    this.target = new BufferTarget();
    this.output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: this.target,
    });
    this.source = new CanvasSource(canvas as HTMLCanvasElement | OffscreenCanvas, {
      codec: 'avc',
      bitrate: QUALITY_MEDIUM,
      keyFrameInterval: 2,
    });
    this.output.addVideoTrack(this.source, { frameRate: fps });
  }

  async start(): Promise<void> {
    await this.output.start();
  }

  addFrame(timestamp: number, duration: number): Promise<void> {
    return this.source.add(timestamp, duration);
  }

  async finalize(): Promise<ArrayBuffer> {
    await this.output.finalize();
    const buffer = this.target.buffer;
    if (!buffer) throw new Error('Encoding produced an empty result');
    return buffer;
  }

  cancel(): Promise<void> {
    // Mediabunny's cancel is itself idempotent; guard as well so cleanup never throws into the
    // abort listener or a second catch path.
    this.cancelPromise ??= this.output
      .cancel()
      .catch(() => {})
      .then(() => undefined);
    return this.cancelPromise;
  }
}

const defaultPipelineFactory: PipelineFactory = async ({ canvas, fps }) => {
  const pipeline = new MediabunnyPipeline(canvas, fps);
  try {
    await pipeline.start();
  } catch (err) {
    await pipeline.cancel();
    throw err;
  }
  return pipeline;
};

/** OffscreenCanvas where available frees its backing store on close(); HTMLCanvasElement has no equivalent. */
function releaseCanvas(canvas: AnyCanvas): void {
  const maybeClose = (canvas as { close?: () => void }).close;
  if (typeof maybeClose === 'function') {
    try {
      maybeClose.call(canvas);
    } catch {
      /* already released */
    }
  }
}

function defaultCreateCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}
