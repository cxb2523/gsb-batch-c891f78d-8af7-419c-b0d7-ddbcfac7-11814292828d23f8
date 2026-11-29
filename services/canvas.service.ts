export interface CanvasResizeResult {
  /**
   * true when the bitmap or the visible size actually changed and the canvas
   * was rebuilt. false means the call was a no-op (same size and pixel ratio).
   */
  rebuilt: boolean;
  /**
   * true when a previous size existed before this rebuild, so shapes and the
   * undo/redo history have to be remapped to the new coordinate base.
   */
  hadPrevious: boolean;
  /** Horizontal scale factor between the previous and the new visible width. */
  scaleX: number;
  /** Vertical scale factor between the previous and the new visible height. */
  scaleY: number;
}

/**
 * @description Owns the canvas bitmap geometry. Shape coordinates are stored in
 * CSS pixels relative to the canvas, so the visible size is the coordinate base
 * and the pixel ratio only affects the bitmap resolution.
 */
class CanvasService {
  /** Bitmap pixels per CSS pixel currently applied to the canvas. */
  static ratio = 1;
  /** Visible width in CSS pixels (shape coordinate base). */
  static width = 0;
  /** Visible height in CSS pixels (shape coordinate base). */
  static height = 0;
  static initialized = false;

  /**
   * @description Measures the visible canvas area and the current pixel ratio.
   * The canvas fills the window (h-full w-full), so the window inner size is the
   * displayed size; falling back to the canvas' own box keeps SSR/edge cases sane.
   */
  static measure(canvas: HTMLCanvasElement) {
    const width = Math.max(
      1,
      Math.round(window.innerWidth || canvas.clientWidth || canvas.parentElement?.clientWidth || 1)
    );
    const height = Math.max(
      1,
      Math.round(
        window.innerHeight || canvas.clientHeight || canvas.parentElement?.clientHeight || 1
      )
    );
    const ratio = Math.max(1, Math.ceil(window.devicePixelRatio || 1));
    return { width, height, ratio };
  }

  /**
   * @description Rebuilds the canvas bitmap when the visible size or the pixel
   * ratio changed. Repeated calls with the same size are cheap no-ops, which is
   * what prevents rebuilding on every animation frame.
   */
  static resize(canvas: HTMLCanvasElement): CanvasResizeResult {
    const { width, height, ratio } = this.measure(canvas);
    const expectedWidth = Math.round(width * ratio);
    const expectedHeight = Math.round(height * ratio);

    // No-op only when both the tracked geometry and the bitmap are already in
    // sync. Checking the bitmap too keeps a freshly mounted canvas sized even
    // when the window size did not change.
    const bitmapInSync = canvas.width === expectedWidth && canvas.height === expectedHeight;
    if (
      this.initialized &&
      width === this.width &&
      height === this.height &&
      ratio === this.ratio &&
      bitmapInSync
    ) {
      return { rebuilt: false, hadPrevious: true, scaleX: 1, scaleY: 1 };
    }

    const hadPrevious = this.initialized && this.width > 0 && this.height > 0;
    const scaleX = hadPrevious ? width / this.width : 1;
    const scaleY = hadPrevious ? height / this.height : 1;

    this.width = width;
    this.height = height;
    this.ratio = ratio;
    this.initialized = true;

    canvas.width = expectedWidth;
    canvas.height = expectedHeight;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      // The displayed canvas is drawn 1:1 with the offscreen bitmap; the ratio
      // is applied on the offscreen context instead.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    }

    return { rebuilt: true, hadPrevious, scaleX, scaleY };
  }

  /**
   * @description Resizes the offscreen buffer to match the rebuilt canvas and
   * applies the pixel-ratio transform so shapes can keep using CSS coordinates.
   */
  static syncOffscreen(canvas: HTMLCanvasElement, offscreen: HTMLCanvasElement) {
    offscreen.width = canvas.width;
    offscreen.height = canvas.height;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }

  static reset() {
    this.ratio = 1;
    this.width = 0;
    this.height = 0;
    this.initialized = false;
  }
}

export default CanvasService;
