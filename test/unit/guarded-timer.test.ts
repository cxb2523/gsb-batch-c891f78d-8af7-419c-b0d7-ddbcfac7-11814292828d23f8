// Guarded timer: only the scheduling still current may fire, covering manual
// trailer switches, autoplay toggles, replays and unmounts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGuardedTimer } from '../../src/views/components/player/guardedTimer.js';
import { FakeClock } from './fakes.js';

const DELAY_MS = 4_000;

describe('guardedTimer scheduling', () => {
  it('fires its callback once after the delay', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    const fires: number[] = [];

    timer.schedule(DELAY_MS, () => fires.push(1));
    clock.advance(DELAY_MS - 1);
    assert.deepEqual(fires, [], 'not due yet');

    clock.advance(1);
    assert.deepEqual(fires, [1]);
  });

  it('a reschedule retires the previous callback and only the newest scheduling can fire', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    const first: number[] = [];
    const second: number[] = [];

    timer.schedule(DELAY_MS, () => first.push(1));
    timer.cancel(); // the user switched trailer while the first was counting down
    timer.schedule(DELAY_MS, () => second.push(2));
    clock.advance(DELAY_MS);

    assert.deepEqual(first, [], 'the retired scheduling never advances the reel');
    assert.deepEqual(second, [2]);
  });

  it('guards against a callback the clock already queued before it was cancelled', () => {
    // Real browsers can have already pushed the macrotask when cancel() runs;
    // the timer's own generation check is what makes that stale task a no-op.
    // Drive the guard directly instead of relying on the fake clock's queue.
    let queued: Array<() => void> = [];
    const timer = createGuardedTimer({
      setTimeout: handler => {
        queued.push(handler);
        return queued.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: () => {},
    });
    const fires: number[] = [];

    timer.schedule(DELAY_MS, () => fires.push(1));
    timer.schedule(DELAY_MS, () => fires.push(2));
    assert.equal(queued.length, 2, 'both callbacks were queued by the clock');

    // Both stale and current task run in the same flushed batch, as in a host
    // whose event loop was blocked while the user switched trailers.
    const tasks = queued;
    queued = [];
    for (const task of tasks) {
      task();
    }
    assert.deepEqual(fires, [2], 'the first scheduling was retired and must not jump the index');
  });

  it('rescheduling before the deadline restarts the wait from zero', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    const old: number[] = [];
    const fresh: number[] = [];

    timer.schedule(DELAY_MS, () => old.push(1)); // deadline t=4000
    clock.advance(DELAY_MS - 500); // t=3500: the first timer is still pending
    timer.schedule(DELAY_MS, () => fresh.push(1)); // retired; new deadline t=7500
    clock.advance(500); // t=4000: would have fired the first timer
    assert.deepEqual(old, [], 'the retired scheduling does not fire');
    assert.deepEqual(fresh, []);

    clock.advance(DELAY_MS - 501); // t=7499: just before the fresh timer's deadline
    assert.deepEqual(fresh, []);
    clock.advance(1); // t=7500
    assert.deepEqual(fresh, [1]);
    assert.deepEqual(old, []);
  });
});

describe('guardedTimer cancellation', () => {
  it('cancel prevents a pending callback from firing', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    const fires: number[] = [];

    timer.schedule(DELAY_MS, () => fires.push(1));
    timer.cancel(); // autoplay switched off
    clock.advance(DELAY_MS * 10);

    assert.deepEqual(fires, []);
  });

  it('cancelling with nothing scheduled is harmless and scheduling afterwards works', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    const fires: number[] = [];

    timer.cancel();
    timer.schedule(DELAY_MS, () => fires.push(1));
    clock.advance(DELAY_MS);
    assert.deepEqual(fires, [1]);
  });

  it('a callback the clock queued before cancel is suppressed by the generation guard', () => {
    const queued: Array<() => void> = [];
    const timer = createGuardedTimer({
      setTimeout: handler => {
        queued.push(handler);
        return queued.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: () => {},
    });
    const fires: number[] = [];

    timer.schedule(DELAY_MS, () => fires.push(1));
    timer.cancel(); // autoplay switched off after the macrotask was already queued
    const tasks = queued.splice(0);
    for (const task of tasks) {
      task();
    }
    assert.deepEqual(fires, []);
  });
});

describe('guardedTimer dispose (component unmount)', () => {
  it('never fires after dispose and refuses to schedule again', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    const fires: number[] = [];

    timer.schedule(DELAY_MS, () => fires.push(1));
    timer.dispose();
    assert.equal(timer.disposed, true);
    clock.advance(DELAY_MS * 10);
    assert.deepEqual(fires, []);

    timer.schedule(DELAY_MS, () => {
      const seen: number[] = fires;
      seen.push(2);
    });
    clock.advance(DELAY_MS * 10);
    assert.deepEqual(fires, [], 'a disposed timer cannot be re-armed');
  });

  it('dispose is idempotent', () => {
    const clock = new FakeClock();
    const timer = createGuardedTimer(clock);
    timer.dispose();
    timer.dispose();
    assert.equal(timer.disposed, true);
  });
});
