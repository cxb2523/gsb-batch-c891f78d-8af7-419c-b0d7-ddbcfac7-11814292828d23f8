import type { Snapshot } from '#lib/types.js';
import type { Closures, Focus } from './painter.js';

export type Picked = Focus['lines'];

/** How long the fade between two picked sets of lines takes, ms */
export const FADE_MS = 400;

/** Equal by what's in them: the page builds a fresh set holding the same lines on every look */
export function samePicked(a: Picked, b: Picked): boolean {
  return a === b || (a?.size === b?.size && [...(a ?? [])].every((line) => b?.has(line)));
}

/** Linear 0 to 1 progress of a fade that began at `since`; a calm map never animates */
export function fadeProgress(now: number, since: number, calm: boolean): number {
  return calm ? 1 : Math.min(1, Math.max(0, (now - since) / FADE_MS));
}

/** The ease-out line opacity is interpolated with, so a picked set settles rather than cuts */
export function fadeEased(progress: number): number {
  return 1 - (1 - progress) ** 3;
}

/** Shut stretches keyed by line and station pair, in the exact format paintNetwork draws from */
export function closuresFromSnapshot(snapshot: Snapshot | null | undefined): Closures {
  return new Map((snapshot?.status ?? []).map(({ id, closed }) => [id, new Set(closed)]));
}

export interface NetworkPaintInput {
  /** A view, palette, focus or size change is waiting for a paint */
  dirty: boolean;
  /** A geographic↔schematic morph is still running */
  morphing: boolean;
  /** The current line-selection fade, 1 once it has fully settled */
  fade: number;
  /** Fresh closure data has arrived since the last network paint */
  closuresChanged: boolean;
}

/**
 * Whether the network layer has to be repainted this frame.
 *
 * The line fade, the base-map morph and incoming closures are judged together here so a single
 * frame can never show one without the others: a closure update repaints even when nothing else
 * is happening, and a morphing map repaints on every frame, so its shut stretches can't blink
 * out while the geographic and schematic maps fold into each other.
 */
export function needsNetworkPaint({
  dirty,
  morphing,
  fade,
  closuresChanged
}: NetworkPaintInput): boolean {
  return dirty || morphing || fade < 1 || closuresChanged;
}
