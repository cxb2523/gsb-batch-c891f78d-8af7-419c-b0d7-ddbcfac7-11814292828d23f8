import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { NoteNode } from '../types/game.ts';
import {
  evaluateRhythmPress,
  markNoteHit,
  advanceNotes,
  TIER_POINTS,
  type EvaluatePressInput
} from './rhythmPress.ts';
import {
  getHitWindowProgress,
  getMissProgress,
  getStrikeY,
  yToProgress,
  type RhythmLayout
} from './rhythmGeometry.ts';

const desktop: RhythmLayout = { width: 1280, height: 800, hasMobileKeyboard: false };
const mobile: RhythmLayout = { width: 390, height: 700, hasMobileKeyboard: true };

const makeNote = (overrides: Partial<NoteNode> = {}): NoteNode => ({
  id: 'n-0',
  char: 'a',
  wordId: 'w1',
  charIndex: 0,
  laneIndex: 0,
  progress: 1,
  x: 0,
  y: 0,
  hit: false,
  missed: false,
  ...overrides
});

const press = (
  notes: NoteNode[],
  char: string,
  layout: RhythmLayout = desktop,
  targetCharIndex = 0
) =>
  evaluateRhythmPress({
    pressedChar: char,
    targetCharIndex,
    notes,
    layout
  } satisfies EvaluatePressInput);

describe('evaluateRhythmPress timing (visible-position based)', () => {
  test('in-window correct key is a HIT with a tier', () => {
    const note = makeNote({ progress: 1 });
    const result = press([note], 'a');
    assert.equal(result.kind, 'HIT');
    assert.ok(result.tier !== null && result.tier in TIER_POINTS);
  });

  test('note visibly above the ring is EARLY and does not depend on the key', () => {
    const win = getHitWindowProgress(desktop);
    const note = makeNote({ progress: win.min - 0.05 });
    assert.equal(press([note], 'a').kind, 'EARLY');
    // Even the correct key must be rejected while visually outside.
    assert.equal(press([note], 'z').kind, 'EARLY');
  });

  test('note below the ring is LATE', () => {
    const win = getHitWindowProgress(desktop);
    const note = makeNote({ progress: win.max + 0.01 });
    assert.equal(press([note], 'a').kind, 'LATE');
  });

  test('wrong key inside the window is WRONG_KEY, not a hit', () => {
    const note = makeNote({ progress: 1 });
    assert.equal(press([note], 'b').kind, 'WRONG_KEY');
  });

  test('mobile layout window shifts with the raised strike line', () => {
    const winMobile = getHitWindowProgress(mobile);
    const note = makeNote({ progress: winMobile.min + 0.01 });
    assert.equal(press([note], 'a', mobile).kind, 'HIT');
  });
});

describe('single-hit semantics (rapid repeated presses)', () => {
  test('a note already hit is never returned as a target again', () => {
    const note = makeNote({ progress: 1 });
    const hitNotes = markNoteHit([note], note.id);

    // First evaluation on the fresh note succeeds.
    assert.equal(press([note], 'a').kind, 'HIT');

    // After marking it hit, every subsequent press sees NO_TARGET.
    for (let i = 0; i < 5; i++) {
      assert.equal(press(hitNotes, 'a').kind, 'NO_TARGET');
    }
  });

  test('markNoteHit is idempotent and does not mutate the source array', () => {
    const note = makeNote();
    const once = markNoteHit([note], note.id);
    const twice = markNoteHit(once, note.id);
    assert.equal(once[0].hit, true);
    assert.equal(twice[0].hit, true);
    assert.equal(note.hit, false); // original untouched
  });

  test('missed notes cannot be scored either', () => {
    const note = makeNote({ missed: true, progress: 1.2 });
    assert.equal(press([note], 'a').kind, 'NO_TARGET');
  });

  test('simulated burst of 10 presses scores the letter exactly once', () => {
    // Reproduce how App applies presses: synchronously mark the note in the
    // working array before the next event is evaluated.
    let working = [makeNote({ progress: 1 })];
    let hits = 0;
    let rejects = 0;

    for (let i = 0; i < 10; i++) {
      const outcome = press(working, 'a');
      if (outcome.kind === 'HIT' && outcome.note) {
        hits += 1;
        working = markNoteHit(working, outcome.note.id);
      } else {
        rejects += 1;
      }
    }

    assert.equal(hits, 1);
    assert.equal(rejects, 9);
    assert.equal(working.filter(n => n.hit).length, 1);
  });

  test('whole word typed in one burst advances each letter exactly once', () => {
    const word = 'cat';
    let working: NoteNode[] = word.split('').map((char, i) =>
      makeNote({ id: `n-${i}`, char, charIndex: i, progress: 1, laneIndex: i % 4 })
    );
    const scored = new Set<string>();
    let typedIndex = 0;

    // Two presses per letter, all in the same synchronous burst.
    for (const char of word) {
      for (let repeat = 0; repeat < 2; repeat++) {
        const outcome = evaluateRhythmPress({
          pressedChar: char,
          targetCharIndex: typedIndex,
          notes: working,
          layout: desktop
        });
        if (outcome.kind === 'HIT' && outcome.note && !scored.has(outcome.note.id)) {
          scored.add(outcome.note.id);
          working = markNoteHit(working, outcome.note.id);
          typedIndex += 1;
        }
      }
    }

    assert.equal(typedIndex, word.length);
    assert.equal(scored.size, word.length);
    assert.ok(working.every(n => n.hit));
  });
});

describe('advanceNotes auto-miss geometry', () => {
  test('notes crossing the geometric miss line are flagged once', () => {
    const missLine = getMissProgress(desktop);
    const note = makeNote({ progress: missLine - 0.02 });

    // 0.01 per frame: first frame stays above the line.
    const step1 = advanceNotes([note], 1, 0.01, desktop);
    assert.equal(step1.notes[0].missed, false);
    assert.equal(step1.newlyMissed.length, 0);
    assert.ok(step1.notes[0].progress <= missLine);

    // A frame exactly at the line does not flag (must travel past it).
    const step2 = advanceNotes(step1.notes, 1, 0.01, desktop);
    assert.equal(step2.notes[0].missed, false);
    assert.ok(Math.abs(step2.notes[0].progress - missLine) < 1e-12);

    // The next frame crosses it and flags exactly once.
    const step3 = advanceNotes(step2.notes, 1, 0.01, desktop);
    assert.equal(step3.notes[0].missed, true);
    assert.equal(step3.newlyMissed.length, 1);

    // Further frames never re-flag an already missed note.
    const step4 = advanceNotes(step3.notes, 1, 0.01, desktop);
    assert.equal(step4.newlyMissed.length, 0);
  });

  test('hit notes keep falling frozen out of miss accounting', () => {
    const note = makeNote({ hit: true, progress: 0.9 });
    const result = advanceNotes([note], 1, 1, desktop);
    assert.equal(result.notes[0].progress, 0.9);
    assert.equal(result.newlyMissed.length, 0);
  });

  test('miss line tracks the mobile strike line', () => {
    const mobileMiss = getMissProgress(mobile);
    const desktopMiss = getMissProgress(desktop);
    // Both express "one hit-window below the strike line"; different values
    // because strike Y and window size differ.
    assert.notEqual(mobileMiss, desktopMiss);
    const strikeY = getStrikeY(mobile);
    const win = getHitWindowProgress(mobile);
    assert.ok(Math.abs(yToProgress(strikeY, mobile) - 1) < 1e-12);
    assert.ok(mobileMiss > win.max - 1e-12);
  });
});
