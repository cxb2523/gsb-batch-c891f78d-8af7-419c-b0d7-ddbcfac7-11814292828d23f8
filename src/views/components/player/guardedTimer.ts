// ─────────────────────────────────────────────────────────────────────────
// Guarded timer
// ─────────────────────────────────────────────────────────────────────────
// A setTimeout whose callback only runs for the scheduling that is still
// current. Scheduling again, cancelling, or disposing retires the previous
// scheduling: even if the clock has already queued its callback, the stale
// one is a no-op. This is what keeps the Trailer Reel's auto-advance from
// jumping to the wrong index after a manual switch, a toggled-off autoplay,
// or an unmount.
//
// Pure TypeScript (no React, no DOM) with injectable clocks so the tests use
// fake timers deterministically.
// ─────────────────────────────────────────────────────────────────────────

export interface Clock {
  setTimeout(handler: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export interface GuardedTimer {
  /** True once disposed; a disposed timer never schedules again. */
  readonly disposed: boolean;
  /**
   * Retires any previous scheduling and starts a new one. The callback runs
   * only if this is still the latest scheduling at fire time and the timer
   * has not been disposed.
   */
  schedule(delayMs: number, callback: () => void): void;
  /** Retires the current scheduling (if any); its callback will not run. */
  cancel(): void;
  /** Cancels for good. Idempotent; later `schedule` calls are ignored. */
  dispose(): void;
}

export function createGuardedTimer(clock: Clock = { setTimeout, clearTimeout }): GuardedTimer {
  let disposed = false;
  let generation = 0;
  let handle: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    generation++;
    if (handle !== undefined) {
      clock.clearTimeout(handle);
      handle = undefined;
    }
  };

  return {
    get disposed() {
      return disposed;
    },

    schedule(delayMs, callback) {
      if (disposed) {
        return;
      }
      cancel();
      const scheduled = generation;
      handle = clock.setTimeout(() => {
        handle = undefined;
        // A manual switch, autoplay toggle or reschedule bumped the generation;
        // this callback belongs to a reel position that no longer exists.
        if (disposed || scheduled !== generation) {
          return;
        }
        callback();
      }, delayMs);
    },

    cancel,

    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      cancel();
    },
  };
}
