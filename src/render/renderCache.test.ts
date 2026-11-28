import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { generateTimeline } from '../timeline';
import { clearWrapCache, renderFrame, wrapCacheSize } from './renderFrame';

// The line-wrap cache is keyed by font/width/text and must be explicitly clearable, otherwise
// generating one video after another for different texts grows it without bound.
describe('renderFrame wrap cache', () => {
  const render = (text: string) => {
    const tl = generateTimeline({ text, mode: 'normal', seed: 3, lang: 'en' });
    const canvas = createCanvas(240, 240);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    for (let t = 0; t <= tl.duration; t += 0.25) {
      renderFrame(ctx, tl, t, { width: 240, height: 240, watermark: 'test' });
    }
  };

  it('accumulates entries while rendering different texts', () => {
    clearWrapCache();
    expect(wrapCacheSize()).toBe(0);
    render('Hey, how are you doing today?');
    expect(wrapCacheSize()).toBeGreaterThan(0);
  });

  it('clearWrapCache empties the cache between generations', () => {
    clearWrapCache();
    render('first message with its own wording');
    expect(wrapCacheSize()).toBeGreaterThan(0);

    clearWrapCache();
    expect(wrapCacheSize()).toBe(0);

    render('a completely different second message');
    // Only the second generation's entries exist: the first generation's were dropped,
    // so the cache cannot accumulate across consecutive generations.
    expect(wrapCacheSize()).toBeGreaterThan(0);

    const secondOnly = wrapCacheSize();
    clearWrapCache();
    render('a completely different second message');
    expect(wrapCacheSize()).toBe(secondOnly); // re-rendering after a clear starts from zero again

    clearWrapCache();
    expect(wrapCacheSize()).toBe(0);
  });

  it('rendering still works after clearing the cache (no stale-state errors)', () => {
    clearWrapCache();
    render('one');
    clearWrapCache();
    const canvas = createCanvas(240, 240);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    const tl = generateTimeline({ text: 'two', mode: 'breaks', seed: 9, lang: 'en' });
    expect(() => renderFrame(ctx, tl, tl.duration / 2, { width: 240, height: 240, watermark: 'test' })).not.toThrow();
    expect(wrapCacheSize()).toBeGreaterThan(0);
  });

  it('never accumulates entries across generations when cleared each time', () => {
    const texts = [
      'first completely different message',
      'second one with other words entirely',
      'and then a third, again unique text',
      'a fourth generation adds fresh entries',
    ];
    clearWrapCache();
    for (const text of texts) {
      clearWrapCache(); // what encodeMp4 does at the start of every video
      render(text);
      expect(wrapCacheSize()).toBeGreaterThan(0);
    }
    // After four distinct generations the cache is no larger than the last one alone would
    // produce — earlier generations left nothing behind, so it cannot grow without bound.
    const afterFour = wrapCacheSize();
    clearWrapCache();
    render(texts[texts.length - 1]!);
    expect(wrapCacheSize()).toBe(afterFour);
  });
});
