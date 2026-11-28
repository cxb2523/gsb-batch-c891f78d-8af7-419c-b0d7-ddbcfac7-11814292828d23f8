// ─────────────────────────────────────────────────────────────────────────
// Managed player session
// ─────────────────────────────────────────────────────────────────────────
// The lifecycle of one player instance (BitmovinPlayer or PreviewPlayer):
// a single in-flight load with its timeout, the events bound for it, and the
// teardown that cancels everything. Components own the DOM and the player
// construction; this owns the *state*, so a slow load, a late event or a
// switch of source can never touch an interface that has moved on.
//
// The shape is structural: the real Bitmovin PlayerAPI satisfies it, and so
// does the local fake used in unit tests — no Bitmovin licence or network.
// ─────────────────────────────────────────────────────────────────────────

/** The subset of the Bitmovin PlayerAPI a session needs. */
export interface SessionPlayer {
  on(event: string, handler: (event: unknown) => void): void;
  off(event: string, handler: (event: unknown) => void): void;
  load(source: unknown): Promise<unknown>;
  /** Stops a load that is still in flight (or an active source). */
  unload(): Promise<unknown>;
}

/** Injectable timers, so tests drive deadlines deterministically. */
export interface SessionClock {
  setTimeout(handler: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

/** A timed-out load rather than a player rejection. */
export class LoadTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`player.load() timeout after ${timeoutMs / 1000}s`);
    this.name = 'LoadTimeoutError';
  }
}

export interface ManagedSession {
  /** Whether this session has been torn down (unmount or a switch of source). */
  readonly disposed: boolean;
  /**
   * Runs `load` with a deadline. Resolves to one of:
   *  - `{ status: 'loaded' }` — the source loaded before the deadline;
   *  - `{ status: 'error', error }` — the load rejected, or the deadline fired.
   *
   * A second call while one is in flight unloads the first first, and a result
   * that lands after dispose (or after being superseded) is reported as
   * `superseded` so the caller never applies it to a newer interface.
   */
  load(source: unknown): Promise<{ status: 'loaded' } | { status: 'error'; error: Error } | { status: 'superseded' }>;
  /**
   * Binds an event for the lifetime of the session. Every binding is undone on
   * dispose, so handlers cannot outlive the interface they update.
   */
  bind(event: string, handler: (event: unknown) => void): void;
  /**
   * Unbinds every event, clears the load deadline and unloads an in-flight
   * source. Safe to call more than once; later calls do nothing.
   */
  dispose(): void;
}

export interface CreateSessionOptions {
  /** Optional override of the player's own load (the injectable test seam). */
  load?: (source: unknown) => Promise<unknown>;
  /** Load deadline; 0 disables the timeout. */
  timeoutMs?: number;
  /** Clock seam, so tests never wait on real time. */
  clock?: SessionClock;
}

/**
 * Creates a managed session around one player. The component keeps the
 * session in an effect-scoped local and calls `dispose()` in its cleanup,
 * which is the single place every cancellation happens.
 */
export function createManagedSession(player: SessionPlayer, options: CreateSessionOptions = {}): ManagedSession {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const clock = options.clock ?? { setTimeout, clearTimeout };
  const runLoad = options.load ?? ((source: unknown) => player.load(source));

  const bindings = new Map<string, Set<(event: unknown) => void>>();
  let disposed = false;
  let loadGeneration = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;

  const clearDeadline = () => {
    if (timer !== undefined) {
      clock.clearTimeout(timer);
      timer = undefined;
    }
  };

  return {
    get disposed() {
      return disposed;
    },

    bind(event, handler) {
      let handlers = bindings.get(event);
      if (!handlers) {
        handlers = new Set();
        bindings.set(event, handlers);
      }
      handlers.add(handler);
      player.on(event, handler);
    },

    async load(source) {
      if (disposed) {
        return { status: 'superseded' };
      }
      // Supersede a load still in flight: its result must not resolve this one.
      if (pending) {
        loadGeneration++;
        void player.unload().catch(() => {});
      }
      const generation = ++loadGeneration;
      pending = true;
      clearDeadline();

      let deadline: Promise<never> | undefined;
      if (timeoutMs > 0) {
        deadline = new Promise<never>((_, reject) => {
          timer = clock.setTimeout(() => reject(new LoadTimeoutError(timeoutMs)), timeoutMs);
        });
      }

      try {
        if (deadline) {
          await Promise.race([runLoad(source), deadline]);
        } else {
          await runLoad(source);
        }
      } catch (cause) {
        if (disposed || generation !== loadGeneration) {
          return { status: 'superseded' };
        }
        // The deadline (or the player) failed the source: stop anything still
        // loading so a late Ready cannot resurrect it.
        pending = false;
        clearDeadline();
        void player.unload().catch(() => {});
        return { status: 'error', error: cause instanceof Error ? cause : new Error(String(cause)) };
      }

      if (disposed || generation !== loadGeneration) {
        return { status: 'superseded' };
      }
      pending = false;
      clearDeadline();
      return { status: 'loaded' };
    },

    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      loadGeneration++;
      clearDeadline();
      for (const [event, handlers] of bindings) {
        for (const handler of handlers) {
          player.off(event, handler);
        }
      }
      bindings.clear();
      if (pending) {
        pending = false;
        void player.unload().catch(() => {});
      }
    },
  };
}
