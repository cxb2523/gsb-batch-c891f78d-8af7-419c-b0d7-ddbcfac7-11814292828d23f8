// Fakes shared by the lifecycle tests: a player that never touches the DOM or
// a real stream, and a clock whose time only moves when a test says so.

import type { Clock } from '../../src/views/components/player/guardedTimer.js';
import type { SessionPlayer } from '../../src/views/components/player/managedPlayerSession.js';

type Handler = (event: unknown) => void;

/**
 * In-memory stand-in for the Bitmovin PlayerAPI surface the managed session
 * uses. The test decides when `load` settles and can emit events in any
 * order, modelling slow loads, failures and out-of-order callbacks.
 */
export class FakePlayer implements SessionPlayer {
  readonly handlers = new Map<string, Set<Handler>>();
  loadCalls: unknown[] = [];
  unloadCalls = 0;
  offCalls: Array<{ event: string; handler: Handler }> = [];
  private pendingLoad: { resolve: () => void; reject: (e: Error) => void; promise: Promise<unknown> } | undefined;

  on(event: string, handler: Handler): void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler);
  }

  off(event: string, handler: Handler): void {
    this.handlers.get(event)?.delete(handler);
    this.offCalls.push({ event, handler });
  }

  load(source: unknown): Promise<unknown> {
    this.loadCalls.push(source);
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res as () => void;
      reject = rej;
    });
    this.pendingLoad = { resolve, reject, promise };
    return promise;
  }

  unload(): Promise<unknown> {
    this.unloadCalls++;
    const pending = this.pendingLoad;
    this.pendingLoad = undefined;
    // The real player rejects a load interrupted by unload().
    pending?.reject(new Error('load aborted by unload'));
    return Promise.resolve();
  }

  /** Test helper: succeeds the currently pending load. */
  resolveLoad(): void {
    const pending = this.pendingLoad;
    this.pendingLoad = undefined;
    pending?.resolve();
  }

  /** Test helper: fails the currently pending load. */
  rejectLoad(error: Error): void {
    const pending = this.pendingLoad;
    this.pendingLoad = undefined;
    pending?.reject(error);
  }

  /** Test helper: delivers an event to every handler still bound for it. */
  emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(payload);
    }
  }

  /** Test helper: how many handlers are still bound for an event. */
  handlerCount(event: string): number {
    return this.handlers.get(event)?.size ?? 0;
  }
}

interface Scheduled {
  at: number;
  task: () => void;
}

/**
 * Deterministic clock with real setTimeout semantics: a timer's deadline is
 * `current virtual time + delay` at the moment it is scheduled, so timers
 * created between advance() calls still measure their delay correctly.
 */
export class FakeClock implements Clock {
  private now = 0;
  private seq = 0;
  private queue = new Map<number, Scheduled>();
  readonly setTimeoutCalls: Array<{ ms: number }> = [];
  readonly clearCalls: number[] = [];

  setTimeout(handler: () => void, ms: number): ReturnType<typeof setTimeout> {
    const id = ++this.seq;
    this.setTimeoutCalls.push({ ms });
    this.queue.set(id, { at: this.now + ms, task: handler });
    return id as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    const id = handle as unknown as number;
    this.clearCalls.push(id);
    this.queue.delete(id);
  }

  /**
   * Moves virtual time forward by `ms`, running every timer whose deadline
   * falls inside that interval (including timers scheduled while running,
   * whose own delay fits), in deadline order.
   */
  advance(ms: number): void {
    const target = this.now + ms;
    while (true) {
      const due = [...this.queue.entries()].filter(([, s]) => s.at <= target).sort((a, b) => a[1].at - b[1].at);
      const next = due[0];
      if (!next) {
        break;
      }
      const [id, scheduled] = next;
      this.now = Math.max(this.now, scheduled.at);
      this.queue.delete(id);
      scheduled.task();
    }
    this.now = target;
  }

  get pendingCount(): number {
    return this.queue.size;
  }
}
