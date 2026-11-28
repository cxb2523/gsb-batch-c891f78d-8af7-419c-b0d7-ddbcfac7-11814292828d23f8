import { type Canvas, type FabricObject, type Path } from 'fabric';
import {
  isTransparent,
  TransparencyAbortError,
  type IsTransparentOptions,
} from './isTransparent.js';

/**
 * The result of one erase stroke's commit phase: a map of every affected
 * object to the eraser path that was applied to it.
 */
export type EraseCommitResult = Map<FabricObject, Path>;

/**
 * A commit callback performs the (potentially async) application of the
 * eraser path to all targets. It receives an abort signal that fires when the
 * chain becomes stale (a newer stroke started, tool switched, dispose).
 *
 * The callback must apply all targets atomically or throw: a rejection means
 * no object is left in a half-erased state.
 */
export type CommitFn = (signal: AbortSignal) => Promise<EraseCommitResult>;

export type EraseChainOptions = {
  /**
   * Targets whose transparency is inspected after the commit. Transparent
   * ones are removed from the canvas (or from their parent group).
   */
  targets: FabricObject[];
  /** Applies the eraser path to every target. */
  commit: CommitFn;
  /**
   * Optional custom transparency check (e.g. one that owns worker
   * (re)creation and a main-thread fallback). When omitted the pipeline uses
   * {@link isTransparent} with {@link worker}/{@link timeout}.
   * It receives the chain's abort signal and must reject when that signal
   * aborts (see {@link TransparencyAbortError}).
   */
  check?: (object: FabricObject, signal: AbortSignal) => Promise<boolean>;
  /** Optional worker used for the transparency detection. */
  worker?: Worker | null;
  /** Per-check worker timeout, see {@link isTransparent}. */
  timeout?: number;
};

export type EraseChainOutcome =
  | {
      status: 'completed';
      /** objects that were fully erased and removed from the canvas */
      removed: FabricObject[];
      /** objects that still have visible pixels and were kept */
      kept: FabricObject[];
    }
  | {
      status: 'canceled';
      reason: 'superseded' | 'disposed';
    }
  | {
      status: 'failed';
      error: unknown;
    };

/**
 * Serializes and makes cancelable the
 * `commit → transparency detection → removal` lifecycle of erase strokes
 * for a single canvas.
 *
 * Guarantees:
 * - Chains run **serially**: a stroke never snapshots objects while an
 *   earlier commit is still mutating their clipping paths.
 * - Starting a new stroke, switching tools or calling {@link ErasePipeline.cancel}
 *   invalidates every chain that has not removed anything yet. Stale results
 *   can never remove objects, even if their worker replies late.
 * - A terminated/hung detection worker falls back to a main-thread scan (see
 *   {@link isTransparent}), so the chain always settles and never hangs.
 * - A failed commit rejects before any removal happens, so objects are never
 *   left half-erased by the pipeline.
 */
export class ErasePipeline {
  /** bumped on every cancelation; a chain whose token differs is stale */
  private generation = 0;
  /** tail of the serialized chain queue */
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;
  /** abort controllers of currently queued/running chains */
  private readonly controllers = new Set<AbortController>();

  constructor(private readonly canvas: Canvas) {}

  /**
   * Invalidates all in-flight and queued chains: aborts their worker checks
   * and guarantees they will not remove any object.
   * Safe to call repeatedly and after {@link dispose}.
   */
  cancel(): void {
    this.generation++;
    this.controllers.forEach((controller) => controller.abort());
  }

  /**
   * Enqueues a chain. Chains execute in enqueue order; each one captures the
   * current generation and bails out (without removing anything) as soon as a
   * newer chain is scheduled or the pipeline is canceled/disposed.
   */
  run(options: EraseChainOptions): Promise<EraseChainOutcome> {
    const token = this.generation;
    const controller = new AbortController();
    this.controllers.add(controller);

    // the controller stays tracked for the whole lifetime of the chain (not
    // just while queued) so cancel() can abort an in-flight worker check
    const run = this.tail.then(() =>
      this.execute(options, token, controller)
    );
    // the queue itself must never break because a caller ignored a rejection
    this.tail = run
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => this.controllers.delete(controller));
    return run;
  }

  private isStale(token: number, controller: AbortController): boolean {
    return (
      this.disposed ||
      token !== this.generation ||
      controller.signal.aborted
    );
  }

  private async execute(
    options: EraseChainOptions,
    token: number,
    controller: AbortController
  ): Promise<EraseChainOutcome> {
    const { targets, commit, worker, timeout } = options;
    const canceled = (): EraseChainOutcome => ({
      status: 'canceled',
      reason: this.disposed ? 'disposed' : 'superseded',
    });

    try {
      if (this.isStale(token, controller)) {
        return canceled();
      }

      // 1) commit — serialized with every other chain; the signal lets the
      //    callback stop cloning/mutating once the chain becomes stale
      await commit(controller.signal);

      if (this.isStale(token, controller)) {
        return canceled();
      }

      // 2) transparency detection — every check reads the already-committed
      //    clipping state; a stale chain's checks are aborted and their late
      //    worker replies resolve a promise nobody removes objects from
      const check =
        options.check ??
        ((object: FabricObject, signal: AbortSignal) =>
          isTransparent(object, worker ?? undefined, {
            signal,
            timeout,
          } satisfies IsTransparentOptions));
      const verdicts = await Promise.all(
        targets.map(async (object) => {
          const transparent = await check(object, controller.signal);
          return [object, transparent] as const;
        })
      );

      if (this.isStale(token, controller)) {
        return canceled();
      }

      // 3) removal — the only mutating step, performed solely by the latest
      //    live chain against the current canvas tree
      const removed: FabricObject[] = [];
      const kept: FabricObject[] = [];
      verdicts.forEach(([object, transparent]) => {
        if (!transparent) {
          kept.push(object);
          return;
        }
        const parent = object.parent;
        if (parent && parent !== this.canvas) {
          (parent as unknown as { remove: (o: FabricObject) => void }).remove(
            object
          );
          parent.set('dirty', true);
        } else {
          this.canvas.remove(object);
        }
        removed.push(object);
      });

      if (removed.length) {
        this.canvas.requestRenderAll();
      }

      return { status: 'completed', removed, kept };
    } catch (error) {
      if (
        this.isStale(token, controller) ||
        error instanceof TransparencyAbortError
      ) {
        return canceled();
      }
      // commit failure or an unrecoverable detection failure: nothing was
      // removed and the canvas remains fully operable
      console.error('[erase2d] erase chain failed:', error);
      return { status: 'failed', error };
    } finally {
      this.controllers.delete(controller);
    }
  }

  /**
   * Cancels every pending chain and marks the pipeline as unusable.
   * Subsequent {@link run} calls resolve immediately as `canceled`.
   */
  dispose(): void {
    this.cancel();
    this.disposed = true;
  }
}
