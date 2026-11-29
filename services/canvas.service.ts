import Store from '@/store/Store';
import UndoRedoService from '@/services/undo.redo.service';
import MoveService from '@/services/move.service';
import ResizeService from '@/services/resize.service';
import TextModel from '@/models/text.model';
import EraserService from '@/services/eraser.service';

export type CanvasSize = {
  width: number;
  height: number;
};

export type CanvasRebuild = {
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
};

/**
 * @description Owns the canvas backing store dimensions and keeps every piece of state that stores
 * canvas coordinates in the same coordinate space when the viewport changes.
 *
 * Canvas coordinates are expressed in CSS pixels (the context itself is scaled by the device pixel
 * ratio), so when the viewport size changes the shapes are scaled by the same factor as the canvas.
 * The shapes in the store, the snapshots kept by the undo/redo stacks and any gesture that is still
 * in progress are all transformed with the same factor, otherwise an undo after a resize would
 * restore coordinates from the old canvas space.
 */
class CanvasService {
  private static lastWidth = 0;
  private static lastHeight = 0;
  private static lastRatio = 0;

  static getPixelRatio() {
    const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    //a fractional device pixel ratio (e.g. 1.25) would leave blurred edges with a fractional scale
    return Math.max(1, Math.ceil(ratio));
  }

  /**
   * @description The drawing area is the whole window (the canvas is styled `h-full w-full` inside a
   * full height root). The window size is used instead of the parent element size because a parent
   * sized by content would change together with the canvas and could hide a real resize.
   */
  static getViewportSize(): CanvasSize {
    if (typeof window === 'undefined') {
      return { width: 0, height: 0 };
    }

    return {
      width: window.innerWidth,
      height: window.innerHeight,
    };
  }

  static hasSizeChanged(width: number, height: number, ratio: number) {
    return width !== this.lastWidth || height !== this.lastHeight || ratio !== this.lastRatio;
  }

  /**
   * @description The coordinate basis currently used by the canvas (css pixels), which is the size
   * the content was last rescaled to. Pointer handlers compare it with the basis they last saw to
   * remap positions that were captured before a rebuild.
   */
  static getBasis(): CanvasSize {
    return { width: this.lastWidth, height: this.lastHeight };
  }

  /**
   * @description Rebuilds the canvas backing store when (and only when) the viewport size or the
   * device pixel ratio changed. Coordinates of the existing content are rescaled so the drawing
   * keeps its relative position and proportions in the new visible area.
   * @returns the rebuild description, or null when nothing had to be rebuilt
   */
  static sync(
    canvas: HTMLCanvasElement,
    offscreenCanvas: HTMLCanvasElement | null,
    size: CanvasSize,
    parentDiv?: HTMLElement | null
  ): CanvasRebuild | null {
    const ratio = this.getPixelRatio();
    //round to whole CSS pixels so a fractional viewport size does not rebuild the canvas every frame
    const width = Math.max(1, Math.round(size.width));
    const height = Math.max(1, Math.round(size.height));

    const changed = this.hasSizeChanged(width, height, ratio);

    if (!changed) {
      //a new effect run (tool change) recreates the offscreen canvas, restore its size without
      //touching the visible canvas or the shape coordinates
      if (
        offscreenCanvas &&
        (offscreenCanvas.width !== Math.round(width * ratio) ||
          offscreenCanvas.height !== Math.round(height * ratio))
      ) {
        this.applyOffscreenSize(offscreenCanvas, width, height, ratio);
      }
      return null;
    }

    const previousWidth = this.lastWidth;
    const previousHeight = this.lastHeight;
    const isFirstLayout = previousWidth <= 0 || previousHeight <= 0;

    const sx = isFirstLayout ? 1 : width / previousWidth;
    const sy = isFirstLayout ? 1 : height / previousHeight;
    //strokes and font sizes cannot follow a per-axis scale, use the smallest axis factor so the
    //content still fits in the new visible area
    const sizeScale = isFirstLayout ? 1 : Math.min(sx, sy);

    //interaction services check this flag and skip recording a gesture while the coordinate basis
    //is changing, so a half finished drag/drawing can not be written into the history
    Store.isCanvasResizing = true;
    try {
      if (!isFirstLayout && (sx !== 1 || sy !== 1)) {
        //one shared set of visited objects: a CREATE event references the same object that lives in
        //the store, it must not be scaled twice
        const visited = new WeakSet<object>();

        Store.scaleAllShapes(sx, sy, sizeScale, visited);
        //the undo/redo snapshots must use the same coordinate basis as the live shapes
        UndoRedoService.scaleAll(sx, sy, sizeScale, visited);
        //a drag that is still in progress captured its starting snapshot with the old basis
        MoveService.scalePendingState(sx, sy, sizeScale, visited);
        ResizeService.scalePendingState(sx, sy, sizeScale, visited);
        //text being edited lives in html inputs instead of the store
        if (parentDiv) {
          TextModel.scaleHtmlTexts(parentDiv, sx, sy, sizeScale);
        }
        //the eraser trail is a transient visual, it can not be mapped safely
        EraserService.clearTrail();
      }

      this.applySize(canvas, ratio, width, height);
      if (offscreenCanvas) {
        this.applyOffscreenSize(offscreenCanvas, width, height, ratio);
      }

      this.lastWidth = width;
      this.lastHeight = height;
      this.lastRatio = ratio;
    } finally {
      Store.isCanvasResizing = false;
    }

    return { width, height, scaleX: sx, scaleY: sy };
  }

  private static applySize(
    canvas: HTMLCanvasElement,
    ratio: number,
    width: number,
    height: number
  ) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);

    //the element also needs a css size, otherwise its default 300x150 layout box would stretch the
    //bitmap and every pointer coordinate would be offset
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    //assigning width/height resets the context, the pixel ratio transform has to be restored
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }

  /**
   * @description The offscreen buffer owns a ratio scaled backing store like the visible canvas, so
   * the batch is copied 1:1 onto the visible backing store and keeps its full device resolution.
   */
  private static applyOffscreenSize(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    ratio: number
  ) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }
}

export default CanvasService;
