import { describe, expect, it } from 'vitest';
import {
  closuresFromSnapshot,
  FADE_MS,
  fadeEased,
  fadeProgress,
  needsNetworkPaint,
  samePicked
} from '#lib/map/frame.js';
import { LINES, type LineId } from '#lib/lines.js';
import type { Snapshot } from '#lib/types.js';

const picked = (lines: LineId[] | null) => (lines ? new Set(lines) : null);

/** A snapshot whose named lines carry the given station-pair closures */
function snapshotWith(closed: Partial<Record<LineId, string[]>> = {}): Snapshot {
  return {
    at: 1000,
    stale: false,
    trains: [],
    platforms: [],
    status: LINES.map(({ id }) => ({
      id,
      severity: 10,
      status: 'Good service',
      reason: null,
      ...(closed[id] ? { closed: closed[id] } : {})
    }))
  };
}

describe('samePicked', () => {
  it('treats two fresh sets holding the same lines as unchanged', () => {
    expect(samePicked(picked(['central']), picked(['central']))).toBe(true);
    expect(samePicked(null, null)).toBe(true);
  });

  it('spots a different selection, including a different set of the same size', () => {
    expect(samePicked(picked(['central']), picked(['victoria']))).toBe(false);
    expect(samePicked(null, picked(['central']))).toBe(false);
    expect(samePicked(picked(['central', 'victoria']), picked(['central', 'northern']))).toBe(
      false
    );
  });
});

describe('fadeProgress and fadeEased', () => {
  it('runs from 0 to 1 over FADE_MS and eases out toward 1', () => {
    expect(fadeProgress(0, 0, false)).toBe(0);
    expect(fadeProgress(FADE_MS / 2, 0, false)).toBeCloseTo(0.5);
    expect(fadeProgress(FADE_MS, 0, false)).toBe(1);
    expect(fadeProgress(FADE_MS * 3, 0, false)).toBe(1);
    expect(fadeEased(0)).toBe(0);
    expect(fadeEased(1)).toBe(1);
    // cubic ease-out moves faster at the start than the raw linear progress
    expect(fadeEased(0.5)).toBeGreaterThan(0.5);
  });

  it('jumps straight to settled when animations are switched off', () => {
    expect(fadeProgress(0, 0, true)).toBe(1);
  });
});

describe('needsNetworkPaint', () => {
  it('repaints for any single driver on its own', () => {
    expect(
      needsNetworkPaint({ dirty: true, morphing: false, fade: 1, closuresChanged: false })
    ).toBe(true);
    expect(
      needsNetworkPaint({ dirty: false, morphing: true, fade: 1, closuresChanged: false })
    ).toBe(true);
    expect(
      needsNetworkPaint({ dirty: false, morphing: false, fade: 0.4, closuresChanged: false })
    ).toBe(true);
    expect(
      needsNetworkPaint({ dirty: false, morphing: false, fade: 1, closuresChanged: true })
    ).toBe(true);
  });

  it('stays quiet once everything has settled', () => {
    expect(
      needsNetworkPaint({ dirty: false, morphing: false, fade: 1, closuresChanged: false })
    ).toBe(false);
  });

  it('keeps repainting through a base-map switch so a closure never gets an empty frame', () => {
    // the morph holds morphing for its whole duration, including the very first switch frame
    for (const fade of [0, 0.5, 1]) {
      expect(
        needsNetworkPaint({ dirty: false, morphing: true, fade, closuresChanged: false })
      ).toBe(true);
    }
  });
});

describe('closuresFromSnapshot', () => {
  it('keeps the line and station-pair format the painter draws with', () => {
    const closures = closuresFromSnapshot(snapshotWith({ victoria: ['1-2', '2-3'] }));
    expect(closures.get('victoria')).toBeInstanceOf(Set);
    expect([...closures.get('victoria')!].sort()).toEqual(['1-2', '2-3']);
    expect(closures.get('central')?.size ?? 0).toBe(0);
  });

  it('turns a missing snapshot into an empty map rather than throwing', () => {
    expect(closuresFromSnapshot(null).size).toBe(0);
    expect(closuresFromSnapshot(undefined).size).toBe(0);
  });

  it('builds a fresh map each time, so a new snapshot is a detectable change', () => {
    const first = closuresFromSnapshot(snapshotWith());
    const second = closuresFromSnapshot(snapshotWith());
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });
});
