import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCarouselPDF,
  canvasDesignSize,
  isPageSized,
  renderPageToPNG,
  slugify,
  waitForCanvases,
  EXPORT_SCALE,
} from "./export";

// A 1x1 transparent PNG. jsPDF embeds it without decoding pixels, which is all
// the export code itself does with the data URL.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

interface FakeCanvas {
  width: number;
  height: number;
  /** Device pixel ratio the page is drawing at, mirrored in the viewport zoom. */
  zoom: number;
  /** Every multiplier the export asked for, in order. */
  multipliers: number[];
  getZoom(): number;
  requestRenderAll(): void;
  toDataURL(options: { format: string; multiplier: number; quality?: number }): string;
}

/**
 * Stand-in for a PageCanvas canvas. Mirrors the one size invariant that
 * matters here: the backstore is the design size times the pixel ratio, and
 * `getZoom()` is that same ratio.
 */
function pageCanvas(designWidth: number, designHeight: number, dpr = 2): FakeCanvas {
  const canvas: FakeCanvas = {
    width: designWidth * dpr,
    height: designHeight * dpr,
    zoom: dpr,
    multipliers: [],
    getZoom: () => canvas.zoom,
    requestRenderAll: () => {},
    toDataURL: (options) => {
      canvas.multipliers.push(options.multiplier);
      return PNG;
    },
  };
  return canvas;
}

test("a page's logical size comes from its own canvas, not shared state", () => {
  for (const dpr of [1, 1.5, 2, 3]) {
    const canvas = pageCanvas(1200, 627, dpr);
    assert.deepEqual(canvasDesignSize(canvas as never), { width: 1200, height: 627 });
  }
});

test("PNG export is exactly 2x the design size on any display", () => {
  for (const dpr of [1, 2, 3]) {
    const canvas = pageCanvas(1080, 1350, dpr);
    const dataURL = renderPageToPNG(canvas as never);
    assert.equal(dataURL, PNG);
    // Fabric multiplies the backstore (design * dpr) by this factor, so the
    // file's pixel size is design * EXPORT_SCALE whatever the display is.
    assert.deepEqual(canvas.multipliers, [EXPORT_SCALE / dpr]);
  }
});

test("a PDF keeps each page's own size and orientation", async () => {
  const portrait = pageCanvas(1080, 1350, 2);
  const landscape = pageCanvas(1200, 627, 1);
  const story = pageCanvas(1080, 1920, 3);
  const doc = await buildCarouselPDF([portrait, landscape, story] as never);

  const sizes: [number, number][] = [];
  for (let page = 1; page <= doc.getNumberOfPages(); page++) {
    doc.setPage(page);
    sizes.push([doc.internal.pageSize.getWidth(), doc.internal.pageSize.getHeight()]);
  }
  assert.deepEqual(sizes, [
    [1080, 1350],
    [1200, 627],
    [1080, 1920],
  ]);
  // Every page was rendered at 2x its own design size, whatever its DPR.
  assert.deepEqual(portrait.multipliers, [1]);
  assert.deepEqual(landscape.multipliers, [2]);
  assert.deepEqual(story.multipliers, [2 / 3]);
});

test("a page whose frame was switched exports at the new size", async () => {
  const canvas = pageCanvas(1080, 1080, 2);
  assert.deepEqual(canvasDesignSize(canvas as never), { width: 1080, height: 1080 });

  // The frame changes after mount, exactly as applyDimensions retargets it.
  canvas.width = 1080 * 2;
  canvas.height = 1350 * 2;

  const doc = await buildCarouselPDF([canvas] as never);
  assert.equal(doc.getNumberOfPages(), 1);
  assert.deepEqual(
    [doc.internal.pageSize.getWidth(), doc.internal.pageSize.getHeight()],
    [1080, 1350],
  );
});

test("an export waits for a page that has not registered yet", async () => {
  const canvases = new Map<string, FakeCanvas>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const notify = () => listeners.forEach((listener) => listener());
  const register = (id: string, canvas: FakeCanvas) => {
    canvases.set(id, canvas);
    notify();
  };

  register("p1", pageCanvas(1080, 1350, 2));
  const pending = waitForCanvases(
    ["p1", "p2"],
    (id) => canvases.get(id),
    subscribe,
    { timeoutMs: 1000, isReady: () => true },
  );

  // Nothing has resolved while p2 is missing.
  let settled = false;
  void pending.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);

  register("p2", pageCanvas(1200, 627, 2));
  const result = await pending;
  assert.deepEqual(result.map((entry) => entry.pageId), ["p1", "p2"]);
});

test("a page that never registers is skipped at the timeout, not exported blank", async () => {
  const canvases = new Map<string, FakeCanvas>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  canvases.set("p1", pageCanvas(1080, 1350, 2));

  const started = Date.now();
  const result = await waitForCanvases(
    ["p1", "p2"],
    (id) => canvases.get(id),
    subscribe,
    { timeoutMs: 25, isReady: () => true },
  );
  assert.deepEqual(result.map((entry) => entry.pageId), ["p1"]);
  assert.ok(Date.now() - started >= 20);
});

test("a registered page still waiting for its frame is not treated as ready", async () => {
  const canvases = new Map<string, FakeCanvas>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const notify = () => listeners.forEach((listener) => listener());
  // Mounted at the previous frame (1080x1080); the design is 1080x1350.
  const late = pageCanvas(1080, 1080, 2);
  canvases.set("p1", late);
  const expected = { width: 1080, height: 1350 };
  let done = false;
  const pending = waitForCanvases(
    ["p1"],
    (id) => canvases.get(id),
    subscribe,
    { timeoutMs: 1000, isReady: (canvas) => isPageSized(canvas as never, expected) },
  ).then((result) => {
    done = true;
    return result;
  });

  await Promise.resolve();
  assert.equal(done, false);

  // applyDimensions catches the page up and notifies the registry.
  late.width = 1080 * 2;
  late.height = 1350 * 2;
  notify();

  const result = await pending;
  assert.deepEqual(result.map((entry) => entry.pageId), ["p1"]);
});

test("the PDF omits a page that never became ready", async () => {
  const canvases = new Map<string, FakeCanvas>();
  const listeners = new Set<() => void>();
  canvases.set("p1", pageCanvas(1080, 1350, 2));
  canvases.set("p2", pageCanvas(1080, 1080, 2)); // never resized to the frame

  const expected = { width: 1080, height: 1350 };
  const ready = await waitForCanvases(
    ["p1", "p2"],
    (id) => canvases.get(id),
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    { timeoutMs: 25, isReady: (canvas) => isPageSized(canvas as never, expected) },
  );
  const doc = await buildCarouselPDF(ready.map((entry) => entry.canvas) as never);
  assert.equal(doc.getNumberOfPages(), 1);
  assert.deepEqual(
    [doc.internal.pageSize.getWidth(), doc.internal.pageSize.getHeight()],
    [1080, 1350],
  );
});

test("a page is only ready once its own frame is applied, page by page", () => {
  // The editor gives every page the design frame, so readiness is per canvas:
  // a page at the frame is ready, one mounted at an older frame is not, and a
  // page of a different design size never blocks a frame it matches.
  const expected = { width: 1080, height: 1350 };
  assert.equal(isPageSized(pageCanvas(1080, 1350, 2) as never, expected), true);
  assert.equal(isPageSized(pageCanvas(1080, 1080, 2) as never, expected), false);
  assert.equal(isPageSized(pageCanvas(1080, 1350, 1) as never, expected), true);
});

test("export filenames keep the slugify rule", () => {
  assert.equal(slugify("Q3 Recap!"), "q3-recap");
  assert.equal(slugify("  "), "design");
  assert.equal(`${slugify("Weekly habits carousel")}-2.png`, "weekly-habits-carousel-2.png");
});
