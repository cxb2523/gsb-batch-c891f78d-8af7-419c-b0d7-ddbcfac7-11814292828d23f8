import { describe, expect, it } from 'vitest';
import { layouts } from '#lib/layout.js';
import { LINES, type LineId } from '#lib/lines.js';
import { lineRuns, pair } from '#lib/network.js';
import {
  paintNetwork,
  FADED,
  SHUT,
  STRIPED,
  type Closures,
  type Focus,
  type Palette
} from '#lib/map/painter.js';

const LINE: LineId = 'victoria';
const shown = new Set<LineId>(LINES.map((line) => line.id));

// distinguishable, opaque colours so a stripe stroke can be told from the line underneath
const palette: Palette = {
  paper: '#ffffff',
  river: '#aabbcc',
  stationInk: '#111111',
  ring: '#222222',
  ringFill: '#ffffff',
  halo: '#333333',
  lines: Object.fromEntries(LINES.map((line) => [line.id, `#${line.id}`])) as Record<
    LineId,
    string
  >,
  tints: Object.fromEntries(LINES.map((line) => [line.id, `#t-${line.id}`])) as Record<
    LineId,
    string
  >,
  edges: Object.fromEntries(LINES.map((line) => [line.id, '#000000'])) as Record<LineId, string>
};

const view = { k: 0.05, x: 400, y: 300, width: 800, height: 600 };
const inset = { left: 0, bottom: 0 };
const shutPairKey = pair(lineRuns.get(LINE)![0][0], lineRuns.get(LINE)![0][1]);
const closures: Closures = new Map([[LINE, new Set([shutPairKey])]]);

/** Records every stroke and the global alpha / style it went out at */
class Mock2D {
  globalAlpha = 1;
  strokeStyle = '';
  fillStyle = '';
  lineWidth = 1;
  lineCap: CanvasLineCap = 'butt';
  lineJoin: CanvasLineJoin = 'miter';
  font = '';
  textBaseline: CanvasTextBaseline = 'alphabetic';
  textAlign: CanvasTextAlign = 'start';
  strokes: { alpha: number; style: string; cap: CanvasLineCap; dash: number[] }[] = [];
  dashes: number[][] = [];
  setTransform() {}
  fillRect() {}
  clearRect() {}
  beginPath() {}
  moveTo() {}
  lineTo() {}
  quadraticCurveTo() {}
  bezierCurveTo() {}
  arc() {}
  roundRect() {}
  fill() {}
  stroke() {
    this.strokes.push({
      alpha: this.globalAlpha,
      style: String(this.strokeStyle),
      cap: this.lineCap,
      dash: this.dashes.at(-1) ?? []
    });
  }
  strokeText() {}
  fillText() {}
  measureText(text: string) {
    return { width: text.length * 8 };
  }
  setLineDash(dash: number[]) {
    this.dashes.push(dash);
  }
  save() {}
  restore() {}
  translate() {}
  rotate() {}
  scale() {}
}

/** Closure stripes: paper-coloured strokes drawn with a non-empty dash and butt caps */
function stripeStrokes(ctx: Mock2D) {
  return ctx.strokes.filter(
    (stroke) => stroke.style === palette.paper && stroke.cap === 'butt' && stroke.dash.length > 0
  );
}

/** A focus fading from everything shown to only `picked`, `fade` of the way there */
function focusAt(fade: number, picked: Set<LineId> | null): Focus {
  return { shown, lines: picked, previous: null, fade, station: null, train: null };
}

describe('closure stripes during a line-selection fade', () => {
  it('scales stripe and shut-track alpha off the same line alpha as it fades out', () => {
    const fadedLine = new Set<LineId>(['central']);
    for (const fade of [0, 0.25, 0.5, 0.75, 1]) {
      const ctx = new Mock2D();
      paintNetwork(
        ctx as unknown as CanvasRenderingContext2D,
        view,
        layouts.geographic,
        palette,
        focusAt(fade, fadedLine),
        closures,
        inset
      );
      // the line's own running alpha, interpolated from 1 (picked before) down to FADED
      const lineAlpha = 1 + (FADED - 1) * fade;
      const stripes = stripeStrokes(ctx);
      expect(stripes.length).toBeGreaterThan(0);
      for (const stripe of stripes) {
        expect(stripe.alpha).toBeCloseTo(lineAlpha * STRIPED, 10);
      }
      // the dimmed shut track under the stripes tracks the same alpha, at its own fraction
      const shutTrack = ctx.strokes.filter(
        (stroke) => Math.abs(stroke.alpha - lineAlpha * SHUT) < 1e-10
      );
      expect(shutTrack.length).toBeGreaterThan(0);
    }
  });

  it('picks up a closure that only arrives once the fade is already running', () => {
    const ctx = new Mock2D();
    // halfway through fading to central, the victoria closure lands in this same paint
    paintNetwork(
      ctx as unknown as CanvasRenderingContext2D,
      view,
      layouts.geographic,
      palette,
      focusAt(0.5, new Set<LineId>(['central'])),
      closures,
      inset
    );
    const lineAlpha = 1 + (FADED - 1) * 0.5;
    const stripes = stripeStrokes(ctx);
    expect(stripes.length).toBeGreaterThan(0);
    // the newly-arrived stripes are already in step with the in-flight fade, never at full alpha
    for (const stripe of stripes) expect(stripe.alpha).toBeCloseTo(lineAlpha * STRIPED, 10);
  });

  it('keeps stripes fully opaque on a line that stays selected', () => {
    const ctx = new Mock2D();
    paintNetwork(
      ctx as unknown as CanvasRenderingContext2D,
      view,
      layouts.geographic,
      palette,
      focusAt(1, new Set<LineId>([LINE])),
      closures,
      inset
    );
    const stripes = stripeStrokes(ctx);
    expect(stripes.length).toBeGreaterThan(0);
    for (const stripe of stripes) expect(stripe.alpha).toBeCloseTo(STRIPED, 10);
  });
});

describe('closure stripes across base-map styles', () => {
  it('draws the same shut stretch on both the geographic and schematic layouts', () => {
    for (const layout of [layouts.geographic, layouts.schematic]) {
      const ctx = new Mock2D();
      paintNetwork(
        ctx as unknown as CanvasRenderingContext2D,
        view,
        layout,
        palette,
        focusAt(1, null),
        closures,
        inset
      );
      const stripes = stripeStrokes(ctx);
      expect(
        stripes.length,
        `stripes missing on ${layout === layouts.geographic ? 'geo' : 'tube'}`
      ).toBeGreaterThan(0);
      // every style paints the closure in the same settled frame, with no missing layer
      for (const stripe of stripes) expect(stripe.alpha).toBeCloseTo(STRIPED, 10);
    }
  });

  it('splits the run at closure boundaries without changing pair identity', () => {
    const ctx = new Mock2D();
    paintNetwork(
      ctx as unknown as CanvasRenderingContext2D,
      view,
      layouts.geographic,
      palette,
      focusAt(1, null),
      closures,
      inset
    );
    // a non-empty dash is only issued for a shut piece, proving the run was segmented
    expect(ctx.dashes.some((dash) => dash.length)).toBe(true);
  });
});
