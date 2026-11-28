// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FabricObject, Path, Rect } from 'fabric';
import { ClippingGroup } from '../src/ClippingGroup.js';
import { EraserBrush } from '../src/EraserBrush.js';

/**
 * happy-dom ships no canvas 2D backend, so the brush's effect-canvas
 * construction is given a stubbed element/context. The behavior under test
 * (atomic commit + abort) never renders pixels.
 */
function installCanvasStub() {
  const fakeCtx = {
    canvas: { width: 0, height: 0 },
    setTransform() {},
    resetTransform() {},
    save() {},
    restore() {},
    scale() {},
  } as unknown as CanvasRenderingContext2D;
  const original = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((tag: any) => {
    if (tag === 'canvas') {
      return {
        width: 0,
        height: 0,
        getContext: () => fakeCtx,
        setAttribute() {},
      } as unknown as HTMLCanvasElement;
    }
    return original(tag);
  });
  return () => vi.restoreAllMocks();
}

function makeCanvas() {
  return {
    backgroundImage: undefined,
    overlayImage: undefined,
    viewportTransform: [1, 0, 0, 1, 0, 0],
    getRetinaScaling: () => 1,
  } as unknown as ConstructorParameters<typeof EraserBrush>[0];
}

const makePath = () =>
  new Path('M 0 0 L 100 100', {
    stroke: 'black',
    globalCompositeOperation: 'destination-out',
  });

describe('EraserBrush.commit — atomic, cancelable commit', () => {
  let restore: () => void;
  afterEach(() => restore?.());

  it('applies an eraser path to every target (clip paths created)', async () => {
    restore = installCanvasStub();
    const brush = new EraserBrush(makeCanvas());
    const a = new Rect({ width: 50, height: 50, fill: 'red', erasable: true });
    const b = new Rect({
      width: 60,
      height: 60,
      fill: 'blue',
      erasable: true,
    });
    const path = makePath();

    const result = await brush.commit({ path, targets: [a, b] });

    expect(result).toBeInstanceOf(Map);
    expect(result.size).toBe(2);
    for (const object of [a, b]) {
      expect(object.clipPath).toBeInstanceOf(ClippingGroup);
      expect((object.clipPath as ClippingGroup).getObjects()).toHaveLength(1);
      expect((object as FabricObject).dirty).toBe(true);
    }
  });

  it('still works without an abort signal (backwards compatible)', async () => {
    restore = installCanvasStub();
    const brush = new EraserBrush(makeCanvas());
    const object = new Rect({
      width: 10,
      height: 10,
      fill: 'red',
      erasable: true,
    });
    const result = await brush.commit({
      path: makePath(),
      targets: [object],
    });
    expect(result.size).toBe(1);
    expect(object.clipPath).toBeInstanceOf(ClippingGroup);
  });

  it('aborts before applying: no object is left half-erased', async () => {
    restore = installCanvasStub();
    const brush = new EraserBrush(makeCanvas());
    const a = new Rect({ width: 10, height: 10, fill: 'red', erasable: true });
    const b = new Rect({
      width: 10,
      height: 10,
      fill: 'blue',
      erasable: true,
    });
    const controller = new AbortController();
    // abort before the clones' microtasks settle
    const promise = brush.commit(
      { path: makePath(), targets: [a, b] },
      controller.signal
    );
    controller.abort();

    await expect(promise).rejects.toThrow();
    // nothing was committed: neither object carries a clipping group
    expect(a.clipPath).toBeUndefined();
    expect(b.clipPath).toBeUndefined();
  });

  it('a clone failure rejects and leaves every target untouched', async () => {
    restore = installCanvasStub();
    const brush = new EraserBrush(makeCanvas());
    const good = new Rect({
      width: 10,
      height: 10,
      fill: 'red',
      erasable: true,
    });
    const bad = new Rect({
      width: 10,
      height: 10,
      fill: 'blue',
      erasable: true,
    });
    const path = makePath();
    vi.spyOn(path, 'clone').mockImplementation(async () => {
      // fail deterministically for one of the two clones
      if ((path.clone as any).mock.calls.length === 2) {
        throw new Error('clone failed');
      }
      return Path.prototype.clone.call(path);
    });

    await expect(
      brush.commit({ path, targets: [good, bad] })
    ).rejects.toThrow('clone failed');

    expect(good.clipPath).toBeUndefined();
    expect(bad.clipPath).toBeUndefined();
  });
});
