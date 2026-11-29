import type * as fabric from "fabric";
import { EXPORT_SCALE, renderPageToPNG, slugify } from "./export";

/**
 * Multi-page export orchestration.
 *
 * The editor keeps one Fabric canvas per page, registered in a plain Map as the
 * pages mount. Exports must describe every page from *that canvas's own*
 * logical dimensions — never from the shared `canvasWidth/canvasHeight`
 * state, which lags when a design is switched, a page is deleted, or the frame
 * is resized between mount and export.
 *
 * Everything here talks to the canvas through `ExportCanvas`, a structural
 * subset of `fabric.StaticCanvas`, so the logic is testable in Node without a
 * DOM (Fabric itself needs a native canvas to construct one).
 */
export interface ExportCanvas {
  /** Logical (CSS-pixel) backstore size, before the DPR/zoom enlargement. */
  getWidth(): number;
  getHeight(): number;
  /** Fabric viewport zoom. PageCanvas pins it to the device pixel ratio. */
  getZoom(): number;
  toDataURL(options?: { format?: string; multiplier?: number; quality?: number }): string;
}

/** Minimal registry surface the editor's pageId -> canvas Map already satisfies. */
export interface CanvasRegistry {
  get(pageId: string): ExportCanvas | undefined;
}

/**
 * The registry the editor exports through. A canvas is only visible while it is
 * mounted *and* its current logical size matches the size its dimension effect
 * last applied. Between registration and that effect — a frame arriving after
 * the canvas was built, or a resize mid-flight — the page reads as not ready,
 * so an export waits instead of rendering the canvas's stale birth size.
 *
 * The marker holds the logical (CSS-pixel) frame. Fabric's backstore is scaled
 * by the viewport zoom (the DPR), so divide `getWidth()` by zoom before
 * comparing — otherwise a retina canvas would never look ready.
 */
export function createExportRegistry(
  canvases: { get(pageId: string): ExportCanvas | undefined },
  readySizes: { get(pageId: string): { width: number; height: number } | undefined },
): CanvasRegistry {
  return {
    get(pageId: string) {
      const canvas = canvases.get(pageId);
      const readySize = readySizes.get(pageId);
      if (!canvas || !readySize) return undefined;
      const { width, height } = logicalSize(canvas);
      if (width !== readySize.width || height !== readySize.height) {
        return undefined;
      }
      return canvas;
    },
  };
}

export interface ReadyPage {
  pageId: string;
  canvas: ExportCanvas;
  width: number;
  height: number;
}

/** Default upper bound for waiting on a page whose canvas has not registered yet. */
export const DEFAULT_READY_TIMEOUT_MS = 5000;
export const POLL_INTERVAL_MS = 50;

/** Structural timer type so tests can inject a virtual clock without a real handle. */
export type TimerFn = (callback: () => void, ms?: number) => unknown;

export interface WaitOptions {
  timeoutMs?: number;
  /** Injection points for tests so the readiness wait never really sleeps. */
  setTimeoutFn?: TimerFn;
  now?: () => number;
}

const delay = (ms: number, setTimeoutFn: TimerFn) =>
  new Promise<void>((resolve) => setTimeoutFn(resolve, ms));

/**
 * Logical (CSS-pixel) frame of a canvas. Fabric's backstore is enlarged by the
 * viewport zoom (DPR); dividing recovers the design dimensions the export and
 * PDF page boxes have to use.
 */
export function logicalSize(canvas: ExportCanvas): { width: number; height: number } {
  const zoom = canvas.getZoom() || 1;
  return { width: canvas.getWidth() / zoom, height: canvas.getHeight() / zoom };
}

/**
 * A registered canvas is only exportable once it has a real, positive logical
 * size. A freshly constructed Fabric canvas briefly keeps the size it was
 * created with before the frame-following effect retargets it (see
 * PageCanvas), and a disposed canvas reports zeroes — treat both as not ready.
 */
export function isExportReady(canvas: ExportCanvas | undefined): canvas is ExportCanvas {
  if (!canvas) return false;
  const { width, height } = logicalSize(canvas);
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

function readyPage(pageId: string, canvas: ExportCanvas): ReadyPage {
  const { width, height } = logicalSize(canvas);
  return { pageId, canvas, width, height };
}

/** Pages that are registered *and* already sized, in the design's page order. */
export function readyPages(pageIds: string[], registry: CanvasRegistry): ReadyPage[] {
  const pages: ReadyPage[] = [];
  for (const pageId of pageIds) {
    const canvas = registry.get(pageId);
    if (isExportReady(canvas)) pages.push(readyPage(pageId, canvas));
  }
  return pages;
}

/**
 * Resolve every requested page to a registered, sized canvas.
 *
 * A page can legitimately be mid-mount when the user hits export: its Fabric
 * canvas is built in an effect and registered after the JSON loads. Wait for
 * those instead of emitting a blank file. Pages still missing when the budget
 * runs out — or pages that no longer exist (deleted, design switched away) —
 * are skipped, and their ids are returned so callers can say so. Nothing is
 * ever rendered at a guessed or shared-state size.
 */
export async function waitForReadyPages(
  pageIds: string[],
  registry: CanvasRegistry,
  options: WaitOptions = {},
): Promise<{ pages: ReadyPage[]; skipped: string[] }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const setTimeoutFn = options.setTimeoutFn ?? setTimeout;
  const now = options.now ?? Date.now;
  const deadline = now() + timeoutMs;

  const collect = () => {
    const pages: ReadyPage[] = [];
    const pending: string[] = [];
    for (const pageId of pageIds) {
      const canvas = registry.get(pageId);
      if (isExportReady(canvas)) pages.push(readyPage(pageId, canvas));
      else pending.push(pageId);
    }
    return { pages, pending };
  };

  let { pages, pending } = collect();
  while (pending.length > 0) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await delay(Math.min(POLL_INTERVAL_MS, remaining), setTimeoutFn);
    ({ pages, pending } = collect());
  }
  return { pages, skipped: pending };
}

/** Filenames keep the existing slug rule; pages are numbered in design order. */
export function pageFilename(slugInput: string, index: number, extension: string): string {
  return `${slugify(slugInput)}-${index + 1}.${extension}`;
}

/**
 * Render one ready page at the fixed 2x design size. The multiplier divides by
 * the canvas zoom so the DPR enlargement cancels out and the PNG is always
 * 2x the page's own logical width/height, never 2x the retina backstore.
 */
export function renderReadyPagePNG(page: ReadyPage, scale: number = EXPORT_SCALE): string {
  return renderPageToPNG(page.canvas as fabric.StaticCanvas, scale);
}

export interface DownloadedPage {
  pageId: string;
  /** One-based position among the *requested* pages, so numbers stay contiguous. */
  index: number;
  filename: string;
  dataURL: string;
  width: number;
  height: number;
}

/**
 * Build the 2x PNG download for every ready page. Not-ready pages are awaited
 * up to the timeout and then skipped, so the function never returns a blank or
 * wrongly sized image. Indexes follow the requested order even when a page is
 * skipped — callers drive the actual staggered download.
 */
export async function buildPagePNGs(
  pageIds: string[],
  registry: CanvasRegistry,
  designName: string,
  options: WaitOptions = {},
): Promise<{ downloads: DownloadedPage[]; skipped: string[] }> {
  const { pages, skipped } = await waitForReadyPages(pageIds, registry, options);
  const downloads = pages.map((page) => {
    const index = pageIds.indexOf(page.pageId);
    return {
      pageId: page.pageId,
      index,
      filename: pageFilename(designName, index, "png"),
      dataURL: renderReadyPagePNG(page),
      width: page.width,
      height: page.height,
    };
  });
  return { downloads, skipped };
}

export interface PDFPageImage {
  pageId: string;
  dataURL: string;
  /** The page's own logical size — each PDF page box is matched to it. */
  width: number;
  height: number;
}

/** Rasterize ready pages for the carousel, each at its own 2x size. */
export async function buildPDFPageImages(
  pageIds: string[],
  registry: CanvasRegistry,
  options: WaitOptions = {},
): Promise<{ images: PDFPageImage[]; skipped: string[] }> {
  const { pages, skipped } = await waitForReadyPages(pageIds, registry, options);
  return {
    images: pages.map((page) => ({
      pageId: page.pageId,
      dataURL: renderReadyPagePNG(page),
      width: page.width,
      height: page.height,
    })),
    skipped,
  };
}
