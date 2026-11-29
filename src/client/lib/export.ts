import type * as fabric from "fabric";

/** Every export renders at 2x the design size: crisp in a feed, still light enough to upload. */
export const EXPORT_SCALE = 2;

export interface DesignSize {
  width: number;
  height: number;
}

export function canvasDesignSize(canvas: fabric.StaticCanvas): DesignSize {
  const zoom = canvas.getZoom() || 1;
  return {
    width: Math.round(canvas.width / zoom),
    height: Math.round(canvas.height / zoom),
  };
}

/**
 * Whether a canvas is drawing a page of the given design size.
 *
 * Kept as a pure helper: an export can check a page against any expected frame,
 * and tests exercise mixed page sizes through it. The editor's own readiness
 * gate tracks per-page frame application instead, so pages are never required
 * to share one size.
 */
export function isPageSized(
  canvas: fabric.StaticCanvas,
  expected: DesignSize,
  tolerance = 1,
): boolean {
  if (!isRenderableFabricCanvas(canvas)) return false;
  const size = canvasDesignSize(canvas);
  return (
    Math.abs(size.width - expected.width) <= tolerance &&
    Math.abs(size.height - expected.height) <= tolerance
  );
}

/**
 * A canvas that has finished its Fabric setup.
 *
 * `registerCanvas` only runs once the page's JSON has loaded and the page
 * preview is watching it, so this is the invariant an export can rely on. The
 * check is structural — tests drive the export code with lightweight stand-ins.
 */
export function isRenderableFabricCanvas(canvas: unknown): canvas is fabric.StaticCanvas {
  const c = canvas as Partial<fabric.StaticCanvas> | null | undefined;
  return (
    !!c &&
    typeof c.toDataURL === "function" &&
    typeof c.getZoom === "function" &&
    typeof c.requestRenderAll === "function"
  );
}

/**
 * Render one page to a PNG data URL at exactly EXPORT_SCALE x the design size.
 *
 * `toDataURL` scales the canvas's own `width` by the multiplier, and the
 * canvas's `width` carries the device pixel ratio. Dividing the multiplier by
 * the zoom cancels the ratio back out, so the output is EXPORT_SCALE x the
 * design size on a retina laptop and on a 1x monitor alike. The size comes from
 * this canvas, never from the editor's shared frame state.
 *
 * Fabric sets `skipControlsDrawing` while exporting, so a selected object's
 * handles never reach the file and the user's selection can stay where it is.
 */
export function renderPageToPNG(canvas: fabric.StaticCanvas, scale = EXPORT_SCALE): string {
  return canvas.toDataURL({
    format: "png",
    multiplier: scale / (canvas.getZoom() || 1),
    quality: 1,
  });
}

export function downloadDataURL(dataURL: string, filename: string) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = dataURL;
  link.click();
}

/** "Q3 Recap!" -> "q3-recap", so exports land under the design's own name. */
export function slugify(name: string, fallback = "design"): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

/** jsPDF swaps the page box to match `orientation`, so it has to describe this page. */
function orientationFor({ width, height }: DesignSize): "landscape" | "portrait" {
  return width > height ? "landscape" : "portrait";
}

/**
 * Assemble the pages into one PDF, the only format LinkedIn accepts for a
 * swipeable carousel since it retired native multi-image carousels in 2023.
 *
 * Each page box is the page canvas's own logical size: a carousel mixing
 * 1080x1350 and 1200x627 slides keeps every slide's aspect ratio instead of
 * forcing the first page's frame onto all of them. `px` is CSS px, so the
 * design's own dimensions become the page box and a 1080x1350 slide keeps the
 * 4:5 aspect LinkedIn recommends.
 *
 * Imported on demand: jsPDF is the single largest thing this app can load, and
 * only the export path ever needs it.
 */
export async function buildCarouselPDF(canvases: fabric.StaticCanvas[]) {
  if (canvases.length === 0) throw new Error("Nothing to export.");
  const { jsPDF } = await import("jspdf");
  const pages = canvases.map((canvas) => ({ canvas, ...canvasDesignSize(canvas) }));
  const first = pages[0];
  const doc = new jsPDF({
    orientation: orientationFor(first),
    unit: "px",
    format: [first.width, first.height],
    compress: true,
  });

  pages.forEach((page, i) => {
    if (i > 0) doc.addPage([page.width, page.height], orientationFor(page));
    doc.addImage(renderPageToPNG(page.canvas), "PNG", 0, 0, page.width, page.height);
  });

  return doc;
}

export async function exportPagesToPDF(canvases: fabric.StaticCanvas[], filename: string) {
  const doc = await buildCarouselPDF(canvases);
  doc.save(filename);
}

// ── Page readiness ────────────────────────────────────────────────────

/**
 * How long an export waits for a page's canvas to register before giving up
 * on it. Registration happens after the page's JSON has loaded, so a page the
 * user just added or one on a design opened a moment ago can still be missing
 * when Export is pressed. Waiting covers that window; the timeout keeps a page
 * that will never register (a corrupt page, a canvas that failed to load) from
 * blocking the export forever.
 */
export const CANVAS_READY_TIMEOUT_MS = 5000;

export interface CanvasEntry<T> {
  pageId: string;
  canvas: T;
}

/** The registered canvases for these pages, in the design's page order. */
export function canvasesInOrder<T>(
  pageIds: readonly string[],
  getCanvas: (pageId: string) => T | undefined,
): CanvasEntry<T>[] {
  const entries: CanvasEntry<T>[] = [];
  for (const pageId of pageIds) {
    const canvas = getCanvas(pageId);
    if (canvas) entries.push({ pageId, canvas });
  }
  return entries;
}

/**
 * Resolve with every page's canvas that is registered and ready, waiting for
 * the rest.
 *
 * `subscribe` is called with a listener that the registry fires whenever a
 * page canvas registers, unregisters or finishes applying its frame. The
 * promise resolves as soon as all requested pages are present and pass
 * `isReady`, and after `timeoutMs` otherwise. A page that never arrives is left
 * out of the result rather than exported blank or at a stale size; the caller
 * decides whether a partial set is acceptable.
 */
export interface WaitForCanvasesOptions<T> {
  timeoutMs?: number;
  /** A canvas that is registered but still before its frame is applied is not ready. */
  isReady?: (canvas: T, pageId: string) => boolean;
}

export function waitForCanvases<T>(
  pageIds: readonly string[],
  getCanvas: (pageId: string) => T | undefined,
  subscribe: (listener: () => void) => () => void,
  options: WaitForCanvasesOptions<T> = {},
): Promise<CanvasEntry<T>[]> {
  const { timeoutMs = CANVAS_READY_TIMEOUT_MS, isReady } = options;
  const collect = () =>
    canvasesInOrder(pageIds, getCanvas).filter((entry) => !isReady || isReady(entry.canvas, entry.pageId));
  const ready = () => collect().length === pageIds.length;
  if (ready()) return Promise.resolve(collect());

  return new Promise<CanvasEntry<T>[]>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
      resolve(collect());
    };
    const check = () => {
      if (ready()) finish();
    };
    unsubscribe = subscribe(check);
    // A canvas may have registered between the first check and subscribing.
    if (done) {
      unsubscribe();
    } else {
      check();
      if (!done) timer = setTimeout(finish, timeoutMs);
    }
  });
}
