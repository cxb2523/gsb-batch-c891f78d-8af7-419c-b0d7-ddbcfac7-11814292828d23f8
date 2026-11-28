// Managed player session: load deadlines, superseding loads and full teardown,
// driven through the FakePlayer + FakeClock so no real stream or licence is
// involved.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LoadTimeoutError, createManagedSession } from '../../src/views/components/player/managedPlayerSession.js';
import { FakeClock, FakePlayer } from './fakes.js';

const TIMEOUT_MS = 30_000;

describe('managedPlayerSession load lifecycle', () => {
  it('reports loaded when the source settles before the deadline', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('source-a');
    player.resolveLoad();
    const result = await resultP;

    assert.deepEqual(result, { status: 'loaded' });
    assert.equal(clock.pendingCount, 0, 'the deadline timer is cleared after a load');
    assert.deepEqual(player.loadCalls, ['source-a']);
  });

  it('fails with a LoadTimeoutError and unloads the slow source when the deadline fires', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('slow-source');
    clock.advance(TIMEOUT_MS);
    const result = await resultP;

    assert.equal(result.status, 'error');
    if (result.status === 'error') {
      assert.ok(result.error instanceof LoadTimeoutError);
      assert.match(result.error.message, /timeout after 30s/);
    }
    assert.equal(player.unloadCalls, 1, 'the timed-out load is cancelled, not left in flight');
    assert.equal(clock.pendingCount, 0);
  });

  it('reports the player rejection and unloads the failed source', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('broken-source');
    player.rejectLoad(new Error('CORS blocked'));
    const result = await resultP;

    assert.equal(result.status, 'error');
    if (result.status === 'error') {
      assert.equal(result.error.message, 'CORS blocked');
    }
    assert.equal(player.unloadCalls, 1);
  });

  it('a load that settles after dispose is reported superseded, not applied', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('source-a');
    session.dispose();
    player.resolveLoad(); // late, after the stage was torn down
    const result = await resultP;

    assert.deepEqual(result, { status: 'superseded' });
  });

  it('a rejection that lands after dispose never surfaces as an error', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('source-a');
    session.dispose();
    player.rejectLoad(new Error('late failure'));
    const result = await resultP;

    assert.deepEqual(result, { status: 'superseded' });
  });

  it('a deadline that fires after dispose does not produce an error', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('source-a');
    session.dispose();
    clock.advance(TIMEOUT_MS);
    const result = await resultP;

    assert.deepEqual(result, { status: 'superseded' });
  });

  it('a second load supersedes the first and unloads its in-flight source', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const firstP = session.load('source-a');
    const secondP = session.load('source-b');
    assert.equal(player.unloadCalls, 1, 'switching source cancels the first load');

    // The first load's late settlement must not resolve the second request.
    player.resolveLoad();
    const first = await firstP;
    assert.deepEqual(first, { status: 'superseded' });

    player.resolveLoad();
    const second = await secondP;
    assert.deepEqual(second, { status: 'loaded' });
    assert.deepEqual(player.loadCalls, ['source-a', 'source-b']);
  });

  it('supports an injected load function as the test seam', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const injected: unknown[][] = [];
    const session = createManagedSession(player, {
      timeoutMs: TIMEOUT_MS,
      clock,
      load: source => {
        injected.push([source]);
        return Promise.resolve();
      },
    });

    const result = await session.load({ custom: true });
    assert.deepEqual(result, { status: 'loaded' });
    assert.deepEqual(injected, [[{ custom: true }]]);
    assert.equal(player.loadCalls.length, 0, 'the player own load was replaced');
  });
});

describe('managedPlayerSession event bindings', () => {
  it('unbinds every bound event on dispose, so late callbacks have no handlers', () => {
    const player = new FakePlayer();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock: new FakeClock() });
    const onReady = () => {};
    const onError = () => {};
    session.bind('ready', onReady);
    session.bind('error', onError);

    assert.equal(player.handlerCount('ready'), 1);
    assert.equal(player.handlerCount('error'), 1);

    session.dispose();

    assert.equal(player.handlerCount('ready'), 0);
    assert.equal(player.handlerCount('error'), 0);
    assert.deepEqual(player.offCalls, [
      { event: 'ready', handler: onReady },
      { event: 'error', handler: onError },
    ]);
  });

  it('events delivered after dispose reach none of the old handlers', () => {
    const player = new FakePlayer();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock: new FakeClock() });
    const seen: unknown[] = [];
    session.bind('caststarted', e => seen.push(e));

    session.dispose();
    player.emit('caststarted', { deviceName: 'Living Room TV' });

    assert.deepEqual(seen, [], 'a late Cast event cannot update the torn-down interface');
  });

  it('bindings made through the session keep working until dispose (in-order events)', () => {
    const player = new FakePlayer();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock: new FakeClock() });
    const states: string[] = [];
    session.bind('ready', () => states.push('ready'));
    session.bind('timechanged', e => states.push(`t:${String(e)}`));

    player.emit('ready');
    player.emit('timechanged', 42);
    assert.deepEqual(states, ['ready', 't:42']);
  });
});

describe('managedPlayerSession dispose', () => {
  it('clears the deadline, unloads an in-flight load and is idempotent', async () => {
    const player = new FakePlayer();
    const clock = new FakeClock();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock });

    const resultP = session.load('source-a');
    assert.equal(clock.pendingCount, 1);

    session.dispose();
    const firstUnloads = player.unloadCalls;
    assert.ok(firstUnloads >= 1);
    assert.equal(clock.pendingCount, 0, 'the deadline timer is cleared');

    session.dispose();
    assert.equal(player.unloadCalls, firstUnloads, 'a second dispose does nothing');
    assert.equal(session.disposed, true);

    const result = await resultP;
    assert.deepEqual(result, { status: 'superseded' });
  });

  it('refuses new loads after dispose', async () => {
    const player = new FakePlayer();
    const session = createManagedSession(player, { timeoutMs: TIMEOUT_MS, clock: new FakeClock() });
    session.dispose();

    const result = await session.load('too-late');
    assert.deepEqual(result, { status: 'superseded' });
    assert.equal(player.loadCalls.length, 0);
  });
});
