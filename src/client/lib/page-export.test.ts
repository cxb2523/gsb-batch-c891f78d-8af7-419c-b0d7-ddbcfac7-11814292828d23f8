import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPagePNGs,
  buildPDFPageImages,
  createExportRegistry,
  isExportReady,
  readyPages,
  waitForReadyPages,
  POLL_INTERVAL_MS,
  type ExportCanvas,
  type TimerFn,
} from "./page-export";
import { buildCarouselPDF } from "./export";
import { encodePNG, pngDimensions } from "./png-util";

// ── Test doubles ──────────────────────────────────────────────────────────

/**
 * Stands in for a Fabric StaticCanvas under Node (the real one needs a native
 * canvas build). PageCanvas builds the backstore at logical*dpr and sets the
 * viewport zoom to that same dpr. The fake tracks both frames, mirroring
 * fabric's `toDataURL({ multiplier })`, which rasterizes the *backstore* at
 * `multiplier * backstoreWidth` — renderPageToPNG then divides multiplier by
 * zoom so the output lands at a fixed multiple of the logical frame.
 */
class FakeCanvas implements ExportCanvas {
  protected logicalWidth: number;
  protected logicalHeight: number;
  constructor(
    logicalWidth: number,
    logicalHeight: number,
    private readonly zoomValue = 1,
  ) {
    this.logicalWidth = logicalWidth;
    this.logicalHeight = logicalHeight;
  }

  /** Fabric's getWidth reads the backstore (logical * dpr). */
  getWidth() {
    return this.logicalWidth * this.zoomValue;
  }
  getHeight() {
    return this.logicalHeight * this.zoomValue;
  }
  getZoom() {
    return this.zoomValue;
  }

  /** Simulate PageCanvas applying a new logical frame. */
  setLogicalSize(width: number, height: number) {
    this.logicalWidth = width;
    this.logicalHeight = height;
  }

  toDataURL(options: { multiplier?: number } = {}): string {
    const multiplier = options.multiplier ?? 1;
    const buf = encodePNG(
      Math.round(this.getWidth() * multiplier),
      Math.round(this.getHeight() * multiplier),
    );
    return `data:image/png;base64,${buf.toString("base64")}`;
  }
}

/**
 * Canvas whose toDataURL ignores the requested size, to prove the test would
 * catch a regression where the 2x multiplier went missing.
 */
class FixedSizeCanvas extends FakeCanvas {
  constructor(width: number, height: number) {
    super(width, height);
  }
  override toDataURL(): string {
    return `data:image/png;base64,${encodePNG(this.getWidth(), this.getHeight()).toString("base64")}`;
  }
}

/**
 * Virtual clock for the readiness poll. Timers resolve on the microtask queue
 * (no real delay) while `now()` reports virtual elapsed time, so a timeout path
 * runs in microseconds yet still exercises the deadline logic.
 */
class VirtualClock {
  private time = 0;
  readonly setTimeoutFn: TimerFn = (fn: () => void) => {
    this.time += POLL_INTERVAL_MS;
    void Promise.resolve().then(fn);
    return { unref() { return this; } };
  };
  readonly now = () => this.time;
}

const PAGE_IDS = ["p-square", "p-carousel", "p-landscape"];
// Three pages, three different logical frames, mimicking a design whose pages
// were created under different canvas sizes. A 1x display keeps backstore ==
// logical here; the DPR test below exercises the retina case.
function makeRegistry() {
  const canvases = new Map<string, FakeCanvas>([
    ["p-square", new FakeCanvas(1080, 1080)],
    ["p-carousel", new FakeCanvas(1080, 1350)],
    ["p-landscape", new FakeCanvas(1200, 627)],
  ]);
  const readySizes = new Map(
    [...canvases].map(([id, c]) => {
      const zoom = c.getZoom() || 1;
      return [id, { width: c.getWidth() / zoom, height: c.getHeight() / zoom }];
    }),
  );
  return { canvases, readySizes, registry: createExportRegistry(canvases, readySizes) };
}

// ── 1. Multi-page, different sizes ─────────────────────────────────────────

test("PNG export renders every page at 2x its own logical size", async () => {
  const { registry } = makeRegistry();
  const { downloads, skipped } = await buildPagePNGs(PAGE_IDS, registry, "Q3 Recap!");

  assert.deepEqual(skipped, []);
  assert.equal(downloads.length, 3);
  assert.deepEqual(
    downloads.map((d) => [d.width, d.height]),
    [
      [1080, 1080],
      [1080, 1350],
      [1200, 627],
    ],
  );
  // Each PNG is exactly 2x the page's own frame, not a shared global size.
  assert.deepEqual(
    downloads.map((d) => pngDimensions(d.dataURL)),
    [
      { width: 2160, height: 2160 },
      { width: 2160, height: 2700 },
      { width: 2400, height: 1254 },
    ],
  );
  // Indexes follow design order and filenames keep the slug rule.
  assert.deepEqual(
    downloads.map((d) => d.filename),
    ["q3-recap-1.png", "q3-recap-2.png", "q3-recap-3.png"],
  );
  assert.deepEqual(downloads.map((d) => d.index), [0, 1, 2]);
});

test("DPR zoom cancels out: a retina canvas still exports at 2x the logical size", async () => {
  // A retina display stores the backstore at logical*dpr (2160x2700) and fabric
  // reports zoom = dpr = 2. renderPageToPNG passes multiplier = 2 / zoom, so the
  // output is backstore * (2/dpr) = 2x logical — identical to a 1x display.
  const retina = new FakeCanvas(1080, 1350, 2);
  assert.deepEqual([retina.getWidth(), retina.getHeight()], [2160, 2700]);
  const registry = createExportRegistry(
    new Map([["p", retina]]),
    new Map([["p", { width: 1080, height: 1350 }]]),
  );
  const { downloads } = await buildPagePNGs(["p"], registry, "Retina Deck");
  assert.deepEqual(pngDimensions(downloads[0].dataURL), { width: 2160, height: 2700 });

  // Same logical frame on a 1x external monitor yields the identical PNG size.
  const standard = new FakeCanvas(1080, 1350, 1);
  const registry2 = createExportRegistry(
    new Map([["p", standard]]),
    new Map([["p", { width: 1080, height: 1350 }]]),
  );
  const other = await buildPagePNGs(["p"], registry2, "Retina Deck");
  assert.deepEqual(pngDimensions(other.downloads[0].dataURL), { width: 2160, height: 2700 });
});

test("the 2x multiplier is actually passed through to the canvas", async () => {
  const fixed = new FixedSizeCanvas(100, 200);
  const registry = createExportRegistry(
    new Map([["p", fixed]]),
    new Map([["p", { width: 100, height: 200 }]]),
  );
  const { downloads } = await buildPagePNGs(["p"], registry, "x");
  // FixedSizeCanvas ignores multiplier, so its output stays at logical size —
  // proving the assertion above would fail if export stopped scaling.
  assert.deepEqual(pngDimensions(downloads[0].dataURL), { width: 100, height: 200 });
  // The normal fake, with the same frame, doubles.
  const normal = new FakeCanvas(100, 200);
  const registry2 = createExportRegistry(
    new Map([["p", normal]]),
    new Map([["p", { width: 100, height: 200 }]]),
  );
  const ok = await buildPagePNGs(["p"], registry2, "x");
  assert.deepEqual(pngDimensions(ok.downloads[0].dataURL), { width: 200, height: 400 });
});

test("PDF gives every page its own page box, preserving each page's aspect ratio", async () => {
  const { registry } = makeRegistry();
  const { images, skipped } = await buildPDFPageImages(PAGE_IDS, registry);
  assert.deepEqual(skipped, []);

  const doc = await buildCarouselPDF(images);
  const text = doc.output();
  const mediaBoxes = [...text.matchAll(/MediaBox\s*\[([^\]]+)\]/g)].map((m) =>
    m[1].trim().split(/\s+/).map(Number),
  );
  assert.equal(mediaBoxes.length, 3);
  // PDF points are CSS px * 96/72. Compare ratios rather than absolute points.
  const ratios = mediaBoxes.map(([ , , w, h]) => w / h);
  const expected = [1080 / 1080, 1080 / 1350, 1200 / 627];
  ratios.forEach((r, i) => assert.ok(Math.abs(r - expected[i]) < 1e-6));
  // Orientation follows each page's own box: the landscape page must not be
  // forced portrait by a shared first-page format.
  assert.ok(mediaBoxes[0][2] === mediaBoxes[0][3]); // square
  assert.ok(mediaBoxes[1][2] < mediaBoxes[1][3]); // portrait carousel
  assert.ok(mediaBoxes[2][2] > mediaBoxes[2][3]); // landscape
  // And the point sizes themselves match each page's own frame.
  const scale = 96 / 72;
  assert.ok(Math.abs(mediaBoxes[0][2] - 1080 * scale) < 1e-3);
  assert.ok(Math.abs(mediaBoxes[1][3] - 1350 * scale) < 1e-3);
  assert.ok(Math.abs(mediaBoxes[2][2] - 1200 * scale) < 1e-3);
});

// ── 2. A page not ready at export time ─────────────────────────────────────

test("an unregistered page is awaited and exported once it becomes ready", async () => {
  const clock = new VirtualClock();
  const canvases = new Map<string, FakeCanvas>();
  const readySizes = new Map<string, { width: number; height: number }>();
  const registry = createExportRegistry(canvases, readySizes);

  // The page mounts and finishes sizing after the first readiness poll.
  let polls = 0;
  const mountingTimer: TimerFn = (fn: () => void) => {
    polls += 1;
    if (polls === 3) {
      const canvas = new FakeCanvas(800, 600);
      canvases.set("late", canvas);
      readySizes.set("late", { width: 800, height: 600 });
    }
    void Promise.resolve().then(fn);
    return { unref() { return this; } };
  };
  // Drive both the readiness poll and the delayed mount off virtual time.
  const waitOpts = { timeoutMs: 5000, setTimeoutFn: mountingTimer, now: clock.now };

  const result = await waitForReadyPages(["late"], registry, waitOpts);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.pages[0].pageId, "late");
  assert.deepEqual([result.pages[0].width, result.pages[0].height], [800, 600]);
});

test("a page that never becomes ready is skipped, never rendered blank", async () => {
  const clock = new VirtualClock();
  const registry = createExportRegistry(new Map(), new Map());
  // A short virtual budget: each poll advances virtual time, so the deadline
  // is reached on the microtask queue without any real waiting.
  const waitOpts = { timeoutMs: 150, setTimeoutFn: clock.setTimeoutFn, now: clock.now };

  const result = await waitForReadyPages(["ghost"], registry, waitOpts);
  assert.deepEqual(result.skipped, ["ghost"]);
  assert.deepEqual(result.pages, []);

  // The full PNG path likewise returns no download for the missing page.
  const png = await buildPagePNGs(["ghost"], registry, "Deck", waitOpts);
  assert.deepEqual(png.downloads, []);
  assert.deepEqual(png.skipped, ["ghost"]);

  // And the PDF path returns no images rather than an empty/blank document.
  const pdf = await buildPDFPageImages(["ghost"], registry, waitOpts);
  assert.deepEqual(pdf.images, []);
  assert.deepEqual(pdf.skipped, ["ghost"]);
});

test("a registered canvas whose size has not been applied yet reads as not ready", () => {
  const canvas = new FakeCanvas(1080, 1080); // born at square
  const canvases = new Map([["p", canvas]]);
  const readySizes = new Map<string, { width: number; height: number }>();

  // Registered, but the dimension effect has not marked its intended frame.
  let registry = createExportRegistry(canvases, readySizes);
  assert.equal(isExportReady(registry.get("p")), false);
  assert.deepEqual(readyPages(["p"], registry), []);

  // Intended frame is 1080x1350; until the canvas actually applies it, not ready.
  readySizes.set("p", { width: 1080, height: 1350 });
  assert.equal(isExportReady(registry.get("p")), false);

  // The effect applies the new logical size — now export sees the real frame.
  canvas.setLogicalSize(1080, 1350);
  registry = createExportRegistry(canvases, readySizes);
  assert.equal(isExportReady(registry.get("p")), true);
  assert.deepEqual(
    readyPages(["p"], registry).map((p) => [p.width, p.height]),
    [[1080, 1350]],
  );
});

test("a disposed (zero-size) canvas is treated as not ready", () => {
  const canvas = new FakeCanvas(0, 0);
  const registry = createExportRegistry(
    new Map([["p", canvas]]),
    new Map([["p", { width: 0, height: 0 }]]),
  );
  assert.equal(isExportReady(registry.get("p")), false);
});

// ── 3. Resize / switch / delete, then export ───────────────────────────────

test("after a resize, export uses the canvas's new size, not the old frame", async () => {
  const canvas = new FakeCanvas(1080, 1080);
  const canvases = new Map([["p", canvas]]);
  const readySizes = new Map([["p", { width: 1080, height: 1080 }]]);
  const registry = createExportRegistry(canvases, readySizes);

  // Before resize: 2x of the square frame.
  const before = await buildPagePNGs(["p"], registry, "Deck");
  assert.deepEqual(pngDimensions(before.downloads[0].dataURL), { width: 2160, height: 2160 });

  // The editor retargets the frame. Between applying the ready marker and the
  // canvas catching up, the registry hides the page (no stale-size export).
  readySizes.set("p", { width: 1080, height: 1350 });
  assert.equal(registry.get("p"), undefined);
  canvas.setLogicalSize(1080, 1350);

  const after = await buildPagePNGs(["p"], registry, "Deck");
  assert.deepEqual(pngDimensions(after.downloads[0].dataURL), { width: 2160, height: 2700 });
});

test("a deleted page drops out of the registry and is skipped, surviving pages keep order", async () => {
  const { canvases, readySizes, registry } = makeRegistry();
  const clock = new VirtualClock();
  const waitOpts = { timeoutMs: 5000, setTimeoutFn: clock.setTimeoutFn, now: clock.now };

  // Delete the middle page the way unregisterCanvas does.
  canvases.delete("p-carousel");
  readySizes.delete("p-carousel");

  const { downloads, skipped } = await buildPagePNGs(PAGE_IDS, registry, "Deck", waitOpts);
  assert.deepEqual(skipped, ["p-carousel"]);
  // Numbers stay tied to the requested design order (1 and 3, no renumber).
  assert.deepEqual(downloads.map((d) => d.filename), ["deck-1.png", "deck-3.png"]);
  assert.deepEqual(downloads.map((d) => d.pageId), ["p-square", "p-landscape"]);
});

test("switching designs replaces the registry contents; the old design's pages no longer resolve", () => {
  const first = makeRegistry();
  assert.ok(first.registry.get("p-square"));

  // A design switch unmounts every old canvas before mounting the new design.
  for (const id of PAGE_IDS) {
    first.canvases.delete(id);
    first.readySizes.delete(id);
  }
  for (const id of PAGE_IDS) assert.equal(first.registry.get(id), undefined);

  const nextCanvas = new FakeCanvas(1920, 1080);
  const canvases = new Map([["new-page", nextCanvas]]);
  const readySizes = new Map([["new-page", { width: 1920, height: 1080 }]]);
  const registry = createExportRegistry(canvases, readySizes);
  const pages = readyPages(["new-page"], registry);
  assert.deepEqual([pages[0].width, pages[0].height], [1920, 1080]);
});
