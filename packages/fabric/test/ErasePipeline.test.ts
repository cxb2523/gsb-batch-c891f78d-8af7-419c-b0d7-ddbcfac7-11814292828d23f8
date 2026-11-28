// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { ErasePipeline } from '../src/ErasePipeline.js';
import type { EraseChainOutcome } from '../src/ErasePipeline.js';
import { TransparencyAbortError } from '../src/isTransparent.js';
import type { FabricObject } from 'fabric';

/**
 * Minimal stand-in for a fabric object + canvas.
 * The pipeline only touches `parent`, `set`, `remove`, `requestRenderAll`,
 * so the fake implements exactly that surface deterministically.
 */
function makeFakeObject(name = 'obj') {
  const obj = {
    name,
    parent: undefined as unknown,
    removed: false,
    dirty: false,
    set(_key: string, value: unknown) {
      if (_key === 'dirty') {
        (obj as any).dirty = value;
      }
      return obj;
    },
  } as unknown as FabricObject & { removed: boolean };
  return obj;
}

function makeFakeCanvas() {
  const objects: FabricObject[] = [];
  return {
    objects,
    add(...objs: FabricObject[]) {
      objects.push(...objs);
      objs.forEach((o) => ((o as any).parent = this));
    },
    remove(obj: FabricObject) {
      const i = objects.indexOf(obj);
      if (i >= 0) {
        objects.splice(i, 1);
        (obj as any).removed = true;
      }
    },
    renderCount: 0,
    requestRenderAll() {
      this.renderCount++;
    },
  } as any;
}

/** A controllable transparency check: resolves when `flush` is called. */
function makeManualCheck() {
  const pending: {
    object: FabricObject;
    resolve: (v: boolean) => void;
    reject: (e: unknown) => void;
    signal: AbortSignal;
  }[] = [];
  const check = vi.fn(
    (object: FabricObject, signal: AbortSignal) =>
      new Promise<boolean>((resolve, reject) => {
        pending.push({ object, resolve, reject, signal });
      })
  );
  return {
    check,
    pending,
    /** resolve every queued check with per-object verdicts */
    async flush(verdictFor: (o: FabricObject) => boolean) {
      const current = pending.splice(0, pending.length);
      current.forEach((p) =>
        p.signal.aborted
          ? p.reject(new TransparencyAbortError())
          : p.resolve(verdictFor(p.object))
      );
      // let the pipeline's microtasks run
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

const noopCommit = vi.fn(async () => new Map());

/** flush enough microtask ticks for an awaited chain to reach its check */
const tick = (times = 4) =>
  Array.from({ length: times }, () => Promise.resolve()).reduce(
    (p) => p.then(() => undefined),
    Promise.resolve()
  );

describe('ErasePipeline — acceptance paths', () => {
  it('normal erase: fully transparent objects are removed, others kept', async () => {
    const canvas = makeFakeCanvas();
    const fully = makeFakeObject('fully');
    const partial = makeFakeObject('partial');
    canvas.add(fully, partial);
    const pipeline = new ErasePipeline(canvas);

    const outcome = await pipeline.run({
      targets: [fully, partial],
      commit: noopCommit,
      check: async (object) => object === fully,
    });

    expect(outcome.status).toBe('completed');
    expect((fully as any).removed).toBe(true);
    expect((partial as any).removed).toBe(false);
    expect(canvas.objects).toEqual([partial]);
    expect(canvas.renderCount).toBe(1);
    if (outcome.status === 'completed') {
      expect(outcome.removed).toEqual([fully]);
      expect(outcome.kept).toEqual([partial]);
    }
  });

  it('chains run serially: a later commit never starts before an earlier chain settles', async () => {
    const canvas = makeFakeCanvas();
    const pipeline = new ErasePipeline(canvas);
    const order: string[] = [];

    let releaseFirst: () => void = () => {};
    const firstCommitGate = new Promise<void>((r) => (releaseFirst = r));

    const run1 = pipeline.run({
      targets: [],
      commit: async () => {
        order.push('commit1:start');
        await firstCommitGate;
        order.push('commit1:end');
        return new Map();
      },
      check: async () => false,
    });
    const run2 = pipeline.run({
      targets: [],
      commit: async () => {
        order.push('commit2:start');
        return new Map();
      },
      check: async () => false,
    });

    await Promise.resolve();
    expect(order).toEqual(['commit1:start']);
    releaseFirst();
    await Promise.all([run1, run2]);
    expect(order).toEqual([
      'commit1:start',
      'commit1:end',
      'commit2:start',
    ]);
  });

  it('fast consecutive erases: only the latest chain can remove objects, stale chains are superseded', async () => {
    const canvas = makeFakeCanvas();
    const a = makeFakeObject('a');
    const b = makeFakeObject('b');
    canvas.add(a, b);
    const pipeline = new ErasePipeline(canvas);

    const first = makeManualCheck();
    const second = makeManualCheck();

    // first stroke starts and is mid-detection when the second stroke begins
    const p1 = pipeline.run({
      targets: [a],
      commit: noopCommit,
      check: first.check,
    });
    await tick();
    expect(first.pending.length).toBe(1);

    // a new stroke supersedes the first
    pipeline.cancel();
    const p2 = pipeline.run({
      targets: [b],
      commit: noopCommit,
      check: second.check,
    });

    // the stale worker finally replies "transparent" — it must be ignored.
    // the aborted check rejects, which the pipeline catches internally.
    await first.flush(() => true);
    const outcome1 = await p1;
    expect(outcome1).toMatchObject({
      status: 'canceled',
      reason: 'superseded',
    });
    expect((a as any).removed).toBe(false);

    await tick();
    expect(second.pending.length).toBe(1);
    await second.flush(() => true);
    const outcome2 = await p2;
    expect(outcome2.status).toBe('completed');
    expect((b as any).removed).toBe(true);
    // a survived the late "transparent" verdict of the stale detection
    expect((a as any).removed).toBe(false);
  });

  it('cancel while a chain is queued: it never commits nor removes', async () => {
    const canvas = makeFakeCanvas();
    const pipeline = new ErasePipeline(canvas);
    const commits: string[] = [];

    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));

    const p1 = pipeline.run({
      targets: [],
      commit: async () => {
        commits.push('first');
        await gate;
        return new Map();
      },
      check: async () => false,
    });
    await tick();

    const secondCommit = vi.fn(async () => {
      commits.push('second');
      return new Map();
    });
    const p2 = pipeline.run({
      targets: [],
      commit: secondCommit,
      check: async () => false,
    });

    pipeline.cancel(); // tool switch while chain 2 is still queued
    release();

    const [o1, o2] = await Promise.all([p1, p2]);
    expect(commits).toEqual(['first']);
    expect(secondCommit).not.toHaveBeenCalled();
    expect(o2.status).toBe('canceled');
    void o1;
  });

  it('tool switch / unmount: cancel() then dispose() abort pending checks and prevent removal', async () => {
    const canvas = makeFakeCanvas();
    const obj = makeFakeObject('obj');
    canvas.add(obj);
    const pipeline = new ErasePipeline(canvas);
    const manual = makeManualCheck();

    const p = pipeline.run({
      targets: [obj],
      commit: noopCommit,
      check: manual.check,
    });
    await tick();
    expect(manual.pending.length).toBe(1);
    expect(manual.pending[0].signal.aborted).toBe(false);

    // simulates switching tools, then unmounting the component
    pipeline.cancel();
    pipeline.dispose();
    expect(manual.pending[0].signal.aborted).toBe(true);

    await manual.flush(() => true);
    const outcome = await p;
    expect(outcome).toMatchObject({ status: 'canceled' });
    expect((obj as any).removed).toBe(false);

    // a pipeline disposed with the canvas must not accept new work
    const after = await pipeline.run({
      targets: [obj],
      commit: noopCommit,
      check: async () => true,
    });
    expect(after.status).toBe('canceled');
    expect(after.status === 'canceled' && after.reason).toBe('disposed');
    expect((obj as any).removed).toBe(false);
  });

  it('detection worker terminated/timed out: the check fallback settles the chain instead of hanging', async () => {
    const canvas = makeFakeCanvas();
    const obj = makeFakeObject('obj');
    canvas.add(obj);
    const pipeline = new ErasePipeline(canvas);

    // simulate isTransparent's own fallback behavior: the worker promise
    // rejects (dead worker) but the injected check recovers locally
    let attempts = 0;
    const resilientCheck = vi.fn(async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error('worker terminated');
      }
      return false; // main-thread fallback says: pixels remain
    });

    const outcome = await pipeline.run({
      targets: [obj],
      commit: noopCommit,
      // the real wiring wraps this in isTransparent; emulate recovery here
      check: async (o, signal) => {
        try {
          return await resilientCheck(o, signal);
        } catch (err) {
          if (signal.aborted) {
            throw new TransparencyAbortError();
          }
          return resilientCheck(o, signal);
        }
      },
    });

    expect(outcome.status).toBe('completed');
    expect((obj as any).removed).toBe(false);
    // canvas stays operable: another chain runs fine afterwards
    const again = await pipeline.run({
      targets: [obj],
      commit: noopCommit,
      check: async () => true,
    });
    expect(again.status).toBe('completed');
    expect((obj as any).removed).toBe(true);
  });

  it('a genuinely failed check (fallback disabled) ends as "failed" and removes nothing', async () => {
    const canvas = makeFakeCanvas();
    const obj = makeFakeObject('obj');
    canvas.add(obj);
    const pipeline = new ErasePipeline(canvas);
    const boom = new Error('unrecoverable');

    const outcome = await pipeline.run({
      targets: [obj],
      commit: noopCommit,
      check: async () => {
        throw boom;
      },
    });

    expect(outcome).toMatchObject({ status: 'failed', error: boom });
    expect((obj as any).removed).toBe(false);
  });

  it('commit failure: no object is removed and the chain reports failure', async () => {
    const canvas = makeFakeCanvas();
    const a = makeFakeObject('a');
    const b = makeFakeObject('b');
    canvas.add(a, b);
    const pipeline = new ErasePipeline(canvas);
    const check = vi.fn(async () => true);
    const boom = new Error('commit exploded');

    const outcome = await pipeline.run({
      targets: [a, b],
      commit: async () => {
        throw boom;
      },
      check,
    });

    expect(outcome).toMatchObject({ status: 'failed', error: boom });
    expect(check).not.toHaveBeenCalled();
    expect((a as any).removed).toBe(false);
    expect((b as any).removed).toBe(false);
    expect(canvas.objects).toHaveLength(2);

    // the failed chain does not break the serial queue
    const next = await pipeline.run({
      targets: [a],
      commit: noopCommit,
      check: async () => true,
    });
    expect(next.status).toBe('completed');
    expect((a as any).removed).toBe(true);
  });

  it('removes nested objects from their parent group, not the canvas', async () => {
    const canvas = makeFakeCanvas();
    const group = makeFakeObject('group');
    (group as any).remove = vi.fn(function (this: any, child: FabricObject) {
      (child as any).removed = true;
    });
    (group as any).parent = canvas;
    canvas.add(group);
    const child = makeFakeObject('child');
    (child as any).parent = group;

    const pipeline = new ErasePipeline(canvas);
    const outcome: EraseChainOutcome = await pipeline.run({
      targets: [child],
      commit: noopCommit,
      check: async () => true,
    });

    expect(outcome.status).toBe('completed');
    expect((group as any).remove).toHaveBeenCalledWith(child);
    expect((child as any).removed).toBe(true);
    expect(canvas.objects).toContain(group);
  });

  it('empty removal does not request a render', async () => {
    const canvas = makeFakeCanvas();
    const obj = makeFakeObject('obj');
    canvas.add(obj);
    const pipeline = new ErasePipeline(canvas);

    const outcome = await pipeline.run({
      targets: [obj],
      commit: noopCommit,
      check: async () => false,
    });

    expect(outcome.status).toBe('completed');
    expect(canvas.renderCount).toBe(0);
  });
});
