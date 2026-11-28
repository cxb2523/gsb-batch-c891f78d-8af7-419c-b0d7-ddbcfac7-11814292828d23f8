/**
 * Single source of truth for the rhythm lane geometry.
 *
 * Both the canvas renderer (RhythmCanvas) and the input/judgment logic
 * (App.tsx) must derive every position from these helpers so that what the
 * player sees (note circle overlapping a target ring) is exactly what the
 * game judges. No timing window may be hard-coded as a raw `progress` value.
 *
 * All dimensions are expressed in canvas CSS pixels. The hit windows are
 * defined as pixel distances from the strike line, which keeps them visually
 * identical regardless of canvas height and regardless of whether the mobile
 * keyboard moved the strike line (0.72 -> 0.50 of the canvas height).
 */

export type RhythmJudgment = 'HIT' | 'EARLY' | 'LATE' | 'MISSED' | 'NONE';
export type HitTier = 'PERFECT' | 'GREAT' | 'GOOD';

export interface RhythmLayout {
  /** Canvas width in CSS pixels. */
  width: number;
  /** Canvas height in CSS pixels. */
  height: number;
  /** Whether the mobile keyboard (which raises the strike line) is visible. */
  hasMobileKeyboard: boolean;
}

/** Strike line height as a fraction of the canvas height, per layout. */
export const STRIKE_RATIO_DESKTOP = 0.72;
export const STRIKE_RATIO_MOBILE = 0.5;

export const NUM_LANES = 4;

/** Target ring radius in pixels (matches the rendered rings). */
export const RING_RADIUS_DESKTOP = 30;
export const RING_RADIUS_MOBILE = 20;

/** Falling note circle radius in pixels (matches the rendered notes). */
export const NOTE_RADIUS_DESKTOP = 34;
export const NOTE_RADIUS_MOBILE = 22;

/**
 * Pixel distance from the strike line for each accuracy tier.
 * PERFECT: note center basically inside the ring.
 * GREAT:  note still mostly overlapping the ring.
 * GOOD:   note edge just reaches/touches the ring edge (full hit window).
 */
export const PERFECT_RING_RATIO = 0.6;
export const GREAT_RING_RATIO = 1.1;
/** Full hit window = note radius + ring radius (circles visually touch). */
export const HIT_WINDOW_NOTE_RATIO = 1;

export const isMobileLayout = (width: number, hasMobileKeyboard: boolean): boolean =>
  width < 640 || hasMobileKeyboard;

export const getStrikeRatio = (hasMobileKeyboard: boolean): number =>
  hasMobileKeyboard ? STRIKE_RATIO_MOBILE : STRIKE_RATIO_DESKTOP;

export const getRingRadius = (width: number, hasMobileKeyboard: boolean): number =>
  isMobileLayout(width, hasMobileKeyboard) ? RING_RADIUS_MOBILE : RING_RADIUS_DESKTOP;

export const getNoteRadius = (width: number, hasMobileKeyboard: boolean): number =>
  isMobileLayout(width, hasMobileKeyboard) ? NOTE_RADIUS_MOBILE : NOTE_RADIUS_DESKTOP;

/** Y coordinate (canvas pixels) of the strike line / target ring centers. */
export const getStrikeY = (layout: RhythmLayout): number =>
  layout.height * getStrikeRatio(layout.hasMobileKeyboard);

export const getLaneWidth = (layout: RhythmLayout): number =>
  layout.width / (NUM_LANES + 1);

/** X coordinate (canvas pixels) of a lane center. */
export const getLaneX = (layout: RhythmLayout, laneIndex: number): number =>
  (laneIndex + 1) * getLaneWidth(layout);

/**
 * Convert note progress (0 = top, 1 = strike line) to a Y coordinate.
 * This is the exact formula used by the renderer: y = progress * strikeY.
 */
export const progressToY = (progress: number, layout: RhythmLayout): number =>
  progress * getStrikeY(layout);

/** Inverse of progressToY. */
export const yToProgress = (y: number, layout: RhythmLayout): number => {
  const strikeY = getStrikeY(layout);
  if (strikeY <= 0) return Number.NEGATIVE_INFINITY;
  return y / strikeY;
};

/** Pixel distance from the note center to the strike line. */
export const getDistanceToStrike = (progress: number, layout: RhythmLayout): number =>
  Math.abs(progressToY(progress, layout) - getStrikeY(layout));

/** Pixel radius of the full hit window (note edge touching the ring edge). */
export const getHitWindowPx = (layout: RhythmLayout): number =>
  getRingRadius(layout.width, layout.hasMobileKeyboard) +
  getNoteRadius(layout.width, layout.hasMobileKeyboard) * HIT_WINDOW_NOTE_RATIO;

export const getPerfectWindowPx = (layout: RhythmLayout): number =>
  getRingRadius(layout.width, layout.hasMobileKeyboard) * PERFECT_RING_RATIO;

export const getGreatWindowPx = (layout: RhythmLayout): number =>
  getRingRadius(layout.width, layout.hasMobileKeyboard) * GREAT_RING_RATIO;

/** Progress at which a note has completely passed the strike line (auto miss). */
export const getMissProgress = (layout: RhythmLayout): number =>
  yToProgress(getStrikeY(layout) + getHitWindowPx(layout), layout);

/** Progress bounds of the full hit window, derived from pixel geometry. */
export const getHitWindowProgress = (layout: RhythmLayout): { min: number; max: number } => {
  const strikeY = getStrikeY(layout);
  const windowPx = getHitWindowPx(layout);
  return {
    min: yToProgress(strikeY - windowPx, layout),
    max: yToProgress(strikeY + windowPx, layout)
  };
};

/**
 * Classify a key press against the note's *visible* position. Inputs only
 * ever reach the three player-facing outcomes; MISSED notes are removed from
 * the active set by the animation loop first, so MISSED/NONE are defensive
 * values for incomplete geometry.
 *
 * - HIT:   the note circle currently overlaps the target ring.
 * - EARLY: the note is still visibly above the ring.
 * - LATE:  the note has crossed below the ring (past the auto-miss line).
 * - NONE:  no usable geometry yet (canvas has not reported its size).
 */
export const classifyPress = (progress: number, layout: RhythmLayout): RhythmJudgment => {
  if (!layout.height || !layout.width) return 'NONE';

  const strikeY = getStrikeY(layout);
  const noteY = progressToY(progress, layout);
  const windowPx = getHitWindowPx(layout);

  if (noteY < strikeY - windowPx) return 'EARLY';
  if (noteY <= strikeY + windowPx) return 'HIT';
  return 'LATE';
};

/** Accuracy tier for a press classified as HIT, based on pixel distance. */
export const getHitTier = (progress: number, layout: RhythmLayout): HitTier => {
  const distance = getDistanceToStrike(progress, layout);
  if (distance <= getPerfectWindowPx(layout)) return 'PERFECT';
  if (distance <= getGreatWindowPx(layout)) return 'GREAT';
  return 'GOOD';
};

/**
 * Mutable singleton holding the latest canvas geometry measured by
 * RhythmCanvas. The judgment logic reads this so rendering and input share
 * the exact same numbers, including after a resize or mobile-keyboard toggle.
 */
let currentLayout: RhythmLayout = { width: 0, height: 0, hasMobileKeyboard: false };

export const setRhythmLayout = (layout: RhythmLayout): void => {
  currentLayout = { ...layout };
};

export const getRhythmLayout = (): RhythmLayout => ({ ...currentLayout });
