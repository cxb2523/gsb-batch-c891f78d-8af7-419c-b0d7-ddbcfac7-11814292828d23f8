import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getStrikeY,
  getStrikeRatio,
  getRingRadius,
  getNoteRadius,
  getHitWindowPx,
  getPerfectWindowPx,
  getGreatWindowPx,
  getHitWindowProgress,
  getMissProgress,
  progressToY,
  yToProgress,
  classifyPress,
  getHitTier,
  getLaneX,
  STRIKE_RATIO_DESKTOP,
  STRIKE_RATIO_MOBILE,
  type RhythmLayout
} from './rhythmGeometry.ts';

const desktop: RhythmLayout = { width: 1280, height: 800, hasMobileKeyboard: false };
const mobile: RhythmLayout = { width: 390, height: 700, hasMobileKeyboard: true };

describe('shared strike-line geometry', () => {
  test('strike line matches the canvas render formula in both layouts', () => {
    assert.equal(getStrikeY(desktop), 800 * STRIKE_RATIO_DESKTOP);
    assert.equal(getStrikeY(desktop), 576);
    assert.equal(getStrikeY(mobile), 700 * STRIKE_RATIO_MOBILE);
    assert.equal(getStrikeY(mobile), 350);
    assert.equal(getStrikeRatio(true), STRIKE_RATIO_MOBILE);
    assert.equal(getStrikeRatio(false), STRIKE_RATIO_DESKTOP);
  });

  test('progress<->Y conversions are exact inverses', () => {
    for (const layout of [desktop, mobile]) {
      for (const p of [0, 0.25, 0.5, 0.72, 1, 1.2]) {
        const y = progressToY(p, layout);
        assert.ok(Math.abs(yToProgress(y, layout) - p) < 1e-12);
      }
    }
  });

  test('hit window is symmetric around the strike line in pixels', () => {
    const win = getHitWindowProgress(desktop);
    const strikeY = getStrikeY(desktop);
    const windowPx = getHitWindowPx(desktop);
    assert.ok(Math.abs(progressToY(win.min, desktop) - (strikeY - windowPx)) < 1e-9);
    assert.ok(Math.abs(progressToY(win.max, desktop) - (strikeY + windowPx)) < 1e-9);
  });

  test('pixel window stays constant while progress window changes with height', () => {
    // Same phone width, but canvas height changes (keyboard open shrinks the
    // canvas). The pixel window is identical; the progress representation moves.
    const tall: RhythmLayout = { width: 390, height: 800, hasMobileKeyboard: true };
    const short: RhythmLayout = { width: 390, height: 500, hasMobileKeyboard: true };
    assert.equal(getHitWindowPx(tall), getHitWindowPx(short));
    assert.notDeepEqual(getHitWindowProgress(tall), getHitWindowProgress(short));
  });
});

describe('classifyPress matches the visible note position', () => {
  test('desktop: early while visibly above the ring, hit inside, late below', () => {
    const strikeY = getStrikeY(desktop);
    const windowPx = getHitWindowPx(desktop);

    // Note center one pixel above the hit-window edge => still above ring.
    const earlyProgress = yToProgress(strikeY - windowPx - 1, desktop);
    assert.equal(classifyPress(earlyProgress, desktop), 'EARLY');

    // Note center exactly at the upper window edge => touching ring => HIT.
    const edgeProgress = yToProgress(strikeY - windowPx, desktop);
    assert.equal(classifyPress(edgeProgress, desktop), 'HIT');

    // Note right on the strike line => HIT.
    assert.equal(classifyPress(1, desktop), 'HIT');

    // Note center one pixel inside the lower window edge => still HIT.
    const lateHit = yToProgress(strikeY + windowPx - 1, desktop);
    assert.equal(classifyPress(lateHit, desktop), 'HIT');

    // Just beyond the lower edge => LATE (visible below the ring).
    const lateProgress = yToProgress(strikeY + windowPx + 1, desktop);
    assert.equal(classifyPress(lateProgress, desktop), 'LATE');

    // Anything further below stays LATE for input; the animation loop marks
    // such notes missed and removes them from the active set.
    assert.equal(classifyPress(getMissProgress(desktop) + 0.05, desktop), 'LATE');
  });

  test('mobile keyboard layout: windows follow the raised strike line', () => {
    const strikeY = getStrikeY(mobile);
    const windowPx = getHitWindowPx(mobile);

    const earlyProgress = yToProgress(strikeY - windowPx - 1, mobile);
    assert.equal(classifyPress(earlyProgress, mobile), 'EARLY');
    assert.equal(classifyPress(1, mobile), 'HIT');
    const lateProgress = yToProgress(strikeY + windowPx + 1, mobile);
    assert.equal(classifyPress(lateProgress, mobile), 'LATE');
  });

  test('the same progress value can be EARLY on desktop but HIT on mobile', () => {
    // The old code hard-coded progress 0.70..1.15. With geometry-based
    // windows the classification must differ when the strike line moves.
    const desktopWindow = getHitWindowProgress(desktop);
    const mobileWindow = getHitWindowProgress(mobile);
    // Pick a progress inside the mobile window but above the desktop one.
    const p = (mobileWindow.min + desktopWindow.min) / 2;
    assert.ok(p < desktopWindow.min, 'fixture should be above desktop window');
    assert.ok(p >= mobileWindow.min, 'fixture should be inside mobile window');
    assert.equal(classifyPress(p, desktop), 'EARLY');
    assert.equal(classifyPress(p, mobile), 'HIT');
  });

  test('miss progress equals the lower hit-window boundary', () => {
    for (const layout of [desktop, mobile]) {
      const win = getHitWindowProgress(layout);
      assert.ok(Math.abs(getMissProgress(layout) - win.max) < 1e-12);
    }
  });
});

describe('hit tiers are pixel based', () => {
  test('perfect/great/good boundaries derive from ring radius', () => {
    const strikeY = getStrikeY(desktop);
    const perfectPx = getPerfectWindowPx(desktop);
    const greatPx = getGreatWindowPx(desktop);
    const windowPx = getHitWindowPx(desktop);

    assert.equal(getHitTier(1, desktop), 'PERFECT');
    assert.equal(getHitTier(yToProgress(strikeY + perfectPx - 1, desktop), desktop), 'PERFECT');
    assert.equal(getHitTier(yToProgress(strikeY + perfectPx + 1, desktop), desktop), 'GREAT');
    assert.equal(getHitTier(yToProgress(strikeY + greatPx + 1, desktop), desktop), 'GOOD');
    assert.ok(greatPx < windowPx);
    assert.ok(perfectPx < greatPx);
  });

  test('rings and notes are smaller on mobile layouts', () => {
    assert.ok(getRingRadius(mobile.width, true) < getRingRadius(desktop.width, false));
    assert.ok(getNoteRadius(mobile.width, true) < getNoteRadius(desktop.width, false));
  });
});

describe('lane geometry', () => {
  test('four lanes are centered on the same positions the renderer uses', () => {
    const laneWidth = desktop.width / 5;
    for (let i = 0; i < 4; i++) {
      assert.equal(getLaneX(desktop, i), (i + 1) * laneWidth);
    }
  });
});
