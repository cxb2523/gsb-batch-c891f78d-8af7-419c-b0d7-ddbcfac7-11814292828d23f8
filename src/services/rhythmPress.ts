import type { NoteNode } from '../types/game.ts';
import {
  classifyPress,
  getHitTier,
  getLaneX,
  getMissProgress,
  progressToY,
  type HitTier,
  type RhythmLayout
} from './rhythmGeometry.ts';

export type PressOutcomeKind =
  | 'NO_TARGET'
  | 'ALREADY_RESOLVED'
  | 'EARLY'
  | 'LATE'
  | 'WRONG_KEY'
  | 'HIT';

export interface PressOutcome {
  kind: PressOutcomeKind;
  /** The note the press was evaluated against (when applicable). */
  note: NoteNode | null;
  /** Accuracy tier, only for HIT. */
  tier: HitTier | null;
  /** Screen position used for the floating judgment text. */
  x: number;
  y: number;
}

export interface EvaluatePressInput {
  pressedChar: string;
  targetCharIndex: number;
  notes: NoteNode[];
  layout: RhythmLayout;
}

/**
 * Pure evaluation of one key press against the current word's target note.
 *
 * The function never mutates state; the caller (App) applies its result once.
 * Because it only ever considers notes that are neither `hit` nor `missed`,
 * a letter that was already resolved cannot be scored a second time, no matter
 * how many key events arrive in the same frame.
 *
 * Timing is derived from the note's rendered screen position via the shared
 * rhythm geometry, never from hard-coded progress constants.
 */
export const evaluateRhythmPress = (input: EvaluatePressInput): PressOutcome => {
  const { pressedChar, targetCharIndex, notes, layout } = input;

  const targetNote = notes.find(
    n => !n.hit && !n.missed && n.charIndex === targetCharIndex
  );

  if (!targetNote) {
    return { kind: 'NO_TARGET', note: null, tier: null, x: 0, y: 0 };
  }

  const fallbackX = layout.width ? getLaneX(layout, targetNote.laneIndex) : 0;
  const fallbackY = layout.height ? progressToY(targetNote.progress, layout) : 0;
  const x = targetNote.x || fallbackX;
  const y = targetNote.y || fallbackY;

  // 1. Timing first: the note's visible position decides whether a press
  //    is even acceptable, independent of which key was pressed.
  const timing = layout.height ? classifyPress(targetNote.progress, layout) : 'NONE';

  if (timing === 'EARLY') {
    return { kind: 'EARLY', note: targetNote, tier: null, x, y };
  }
  if (timing === 'LATE' || timing === 'MISSED') {
    return { kind: 'LATE', note: targetNote, tier: null, x, y };
  }

  // While the canvas has not reported geometry yet, refuse silently rather
  // than judging against an unknown window.
  if (timing === 'NONE') {
    return { kind: 'NO_TARGET', note: targetNote, tier: null, x, y };
  }

  // 2. Inside the visual hit window: the key itself decides hit vs wrong key.
  if (pressedChar.toLowerCase() !== targetNote.char.toLowerCase()) {
    return { kind: 'WRONG_KEY', note: targetNote, tier: null, x, y };
  }

  return {
    kind: 'HIT',
    note: targetNote,
    tier: getHitTier(targetNote.progress, layout),
    x,
    y
  };
};

/** Points awarded per accuracy tier (before combo multiplier). */
export const TIER_POINTS: Record<HitTier, number> = {
  PERFECT: 300,
  GREAT: 200,
  GOOD: 100
};

/**
 * Mark a note as hit without mutating the input array. Centralizing this
 * guarantees a single note object transitions to `hit` exactly once.
 */
export const markNoteHit = (notes: NoteNode[], noteId: string): NoteNode[] =>
  notes.map(n => (n.id === noteId && !n.hit ? { ...n, hit: true } : n));

/**
 * Advance notes for one animation frame. Notes crossing the geometric miss
 * line are flagged once; already resolved notes are never touched again.
 * The miss threshold is derived from the same pixel geometry as the hit
 * window, so it follows the strike line when the mobile keyboard toggles.
 */
export const advanceNotes = (
  notes: NoteNode[],
  deltaSeconds: number,
  speedMultiplier: number,
  layout: RhythmLayout
): { notes: NoteNode[]; newlyMissed: NoteNode[] } => {
  const missLine = layout.height ? getMissProgress(layout) : 1.15;
  const newlyMissed: NoteNode[] = [];

  const next = notes.map(note => {
    if (note.hit || note.missed) return note;
    const progress = note.progress + deltaSeconds * speedMultiplier;
    if (progress > missLine) {
      const missedNote = { ...note, progress, missed: true };
      newlyMissed.push(missedNote);
      return missedNote;
    }
    return { ...note, progress };
  });

  return { notes: next, newlyMissed };
};
