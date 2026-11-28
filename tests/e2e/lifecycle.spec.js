import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

/**
 * Lifecycle and recovery guarantees for image -> bead-pattern conversion:
 *
 *  1. a normal conversion leaves canvas and material stats describing the
 *     same grid;
 *  2. cancelling a conversion never lets the stale worker result write back;
 *  3. rapid successive image switches keep only the newest conversion;
 *  4. damaged or palette/size-mismatched drafts are rejected with a readable
 *     message and the editor stays usable.
 *
 * The app exposes a small frozen test/debug surface at
 * `window.__beadStudioDebug` so races and storage timing are driven
 * deterministically instead of relying on CPU/debounce timing.
 */

const DRAFT_KEY = 'bead-grid-studio:draft:v2';

async function waitForIdle(page) {
  await expect(page.locator('#convertOverlay')).not.toHaveClass(/is-visible/, { timeout: 20_000 });
  await expect
    .poll(async () => page.evaluate(() => window.__beadStudioDebug.registry.pendingIds().length))
    .toBe(0);
}

async function uploadFixture(page, name) {
  await page.setInputFiles('#imageInput', resolve('tests/fixtures', name));
  await waitForIdle(page);
  // The draft save is debounced; force it so storage assertions never race.
  await expect.poll(async () => page.evaluate((key) => Boolean(localStorage.getItem(key)), DRAFT_KEY)).toBe(true);
}

async function readDraft(page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), DRAFT_KEY);
}

async function validateDraft(page, draft) {
  return page.evaluate(
    ({ draft, key }) => {
      const debug = window.__beadStudioDebug;
      const record = draft || JSON.parse(localStorage.getItem(key));
      return debug.validateProjectRecord(record, {
        paletteCodes: debug.paletteCodes,
        paletteProviderId: record.version === 1 ? null : debug.paletteProviderId,
      });
    },
    { draft: draft ?? null, key: DRAFT_KEY },
  );
}

test.describe('conversion lifecycle', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (error) => {
      throw new Error(`uncaught page error: ${error.message}`);
    });
    await page.goto('/?lang=zh-CN');
  });

  test('a normal conversion keeps canvas grid and material stats consistent', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');

    const snapshot = await page.evaluate(() => {
      const debug = window.__beadStudioDebug;
      const snap = debug.snapshot();
      // Recompute stats independently from the live grid to prove no cached
      // counters survive: the UI numbers must equal a fresh recount.
      const recomputed = debug.computeGridStats(Int16Array.from(snap.grid), debug.paletteCodes.length);
      return {
        ...snap,
        recomputedTotal: recomputed.total,
        recomputedColors: recomputed.counts.size,
        outOfRange: recomputed.outOfRange.length,
      };
    });

    expect(snapshot.statsTotal).toBeGreaterThan(0);
    expect(snapshot.statsTotal).toBe(snapshot.recomputedTotal);
    expect(snapshot.statsColors).toBe(snapshot.recomputedColors);
    expect(snapshot.outOfRange).toBe(0);
    expect(Number(snapshot.totalBeadsText.replace(/\D/g, ''))).toBe(snapshot.statsTotal);
    // The accepted generation is the newest one and no conversion is pending.
    expect(snapshot.latestAccepted).toBe(snapshot.job);
    expect(snapshot.conversionInProgress).toBe(false);
  });

  test('cancelling a conversion keeps the previous pattern and blocks the stale result', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');
    const before = await page.evaluate(() => window.__beadStudioDebug.snapshot());
    expect(before.statsTotal).toBeGreaterThan(0);

    // Simulate a cancelled generation whose worker resolves late: the registry
    // must refuse its result, so the all-black grid never reaches the canvas.
    const outcome = await page.evaluate((priorGrid) => {
      const debug = window.__beadStudioDebug;
      const job = debug.registry.start();
      debug.registry.cancel(job);
      const lateGrid = new Int16Array(priorGrid.length).fill(2); // all black
      const accepted = debug.simulateConversionResult(job, lateGrid);
      return { accepted, after: debug.snapshot() };
    }, before.grid);

    expect(outcome.accepted).toBe(false);
    // Canvas and stats still describe the previous successful pattern.
    expect(outcome.after.grid).toEqual(before.grid);
    expect(outcome.after.statsTotal).toBe(before.statsTotal);
    expect(outcome.after.conversionInProgress).toBe(false);
    expect(await page.locator('#totalBeads').textContent()).toBe(before.totalBeadsText);
  });

  test('rapid successive conversions retain only the newest generation', async ({ page }) => {
    // Drive the registry directly with interleaved starts like a user quickly
    // switching images: only the final generation may settle successfully.
    const result = await page.evaluate(() => {
      const registry = window.__beadStudioDebug.registry;
      const first = registry.start();
      const second = registry.start();
      const third = registry.start();
      return {
        first,
        second,
        third,
        current: registry.current,
        staleAccepted: registry.settle(first), // old worker resolves late
        secondStale: registry.settle(second), // superseded worker resolves late
        newestAccepted: registry.settle(third), // the authoritative conversion
        latestSettled: registry.latestSettled,
        pending: registry.pendingIds(),
      };
    });

    expect(result.first).toBe(1);
    expect(result.third).toBe(3);
    expect(result.staleAccepted).toBe(false);
    expect(result.secondStale).toBe(false);
    expect(result.newestAccepted).toBe(true);
    expect(result.latestSettled).toBe(3);
    expect(result.pending).toEqual([]);

    // Reset test-driven generations so the real conversions start clean.
    await page.evaluate(() => window.__beadStudioDebug.resetLifecycle());

    // End-to-end: two real rapid uploads end with the last image's pattern and
    // a single accepted generation, with no pending worker.
    await uploadFixture(page, 'monochrome-solid.png');
    await uploadFixture(page, 'rocket-badge.png');
    const snap = await page.evaluate(() => window.__beadStudioDebug.snapshot());
    expect(snap.job).toBe(snap.latestAccepted);
    expect(snap.conversionInProgress).toBe(false);
    expect(snap.statsTotal).toBeGreaterThan(0);
  });

  test('a real cancel through the overlay preserves the prior grid', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');
    const before = await page.evaluate(() => window.__beadStudioDebug.snapshot());

    // The advanced-settings convert button starts inside a collapsed <details>;
    // open it first, then drive the production convert + cancel controls.
    await page.evaluate(() => {
      document.getElementById('advancedSettings').open = true;
    });
    await page.locator('#convertBtn').click();
    await expect(page.locator('#convertOverlay')).toHaveClass(/is-visible/);
    await page.locator('#cancelConvertBtn').click();
    await waitForIdle(page);

    const after = await page.evaluate(() => window.__beadStudioDebug.snapshot());
    expect(after.grid).toEqual(before.grid);
    expect(after.statsTotal).toBe(before.statsTotal);
    await expect(page.locator('#convertOverlay')).not.toHaveClass(/is-visible/);
  });
});

test.describe('draft recovery consistency', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (error) => {
      throw new Error(`uncaught page error: ${error.message}`);
    });
    await page.goto('/?lang=zh-CN');
  });

  test('a corrupt JSON draft is rejected and the editor stays usable', async ({ page }) => {
    await page.evaluate((key) => localStorage.setItem(key, '{broken json'), DRAFT_KEY);
    await page.reload();
    // No restore affordance for an unparseable record.
    await expect(page.locator('#restoreDraftBtn')).toBeHidden();
    // The editor is still fully interactive.
    await expect(page.locator('#patternCanvas')).toBeVisible();
    await expect(page.locator('#emptyUploadBtn')).toBeVisible();
    expect(await page.locator('#totalBeads').textContent()).toBe('0');
  });

  test('a draft whose palette identity mismatches is rejected before rendering', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');
    const draft = await readDraft(page);
    expect(draft).not.toBeNull();
    draft.paletteProvider = 'foreign-palette-v9';
    draft.palette = 'foreign-palette-v9';

    const check = await validateDraft(page, draft);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe('palette');

    // Persist the incompatible record and reload: the recovery entry must hide.
    // Clear the in-memory dirty flag first so the pagehide autosave cannot
    // overwrite the deliberately-corrupted record before recovery validation.
    await page.evaluate(() => window.__beadStudioDebug.clearDirtyForRecoveryTest());
    await page.evaluate(
      ({ key, record }) => localStorage.setItem(key, JSON.stringify(record)),
      { key: DRAFT_KEY, record: draft },
    );
    await page.reload();
    await expect(page.locator('#restoreDraftBtn')).toBeHidden();
    await expect(page.locator('#patternCanvas')).toBeVisible();
    expect(await page.locator('#totalBeads').textContent()).toBe('0');
  });

  test('a draft with an unknown color code is rejected rather than rendered out of range', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');
    const draft = await readDraft(page);
    draft.grid.cells[0] = 'ZZ9';
    const check = await validateDraft(page, draft);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe('color');
  });

  test('a draft whose cell count disagrees with grid dimensions is rejected', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');
    const draft = await readDraft(page);
    draft.grid.cells.pop();
    const check = await validateDraft(page, draft);
    expect(check.ok).toBe(false);
    expect(check.reason).toBe('dimensions');
  });

  test('a valid draft restores and stats, filters and making progress recompute from one grid', async ({ page }) => {
    await uploadFixture(page, 'rocket-badge.png');
    const expected = await page.evaluate(() => window.__beadStudioDebug.snapshot());
    expect(expected.statsTotal).toBeGreaterThan(0);

    await page.reload();
    await expect(page.locator('#restoreDraftBtn')).toBeVisible();
    await page.locator('#restoreDraftBtn').click();
    await waitForIdle(page);

    const restored = await page.evaluate(() => {
      const debug = window.__beadStudioDebug;
      const snap = debug.snapshot();
      const recount = debug.computeGridStats(Int16Array.from(snap.grid), debug.paletteCodes.length);
      // Return plain primitives: Maps do not survive the Playwright serialization
      // boundary, so read size/entries here rather than in the Node assertions.
      return {
        snap,
        recountTotal: recount.total,
        recountColors: recount.counts.size,
        outOfRange: recount.outOfRange.length,
      };
    });
    expect(restored.snap.statsTotal).toBe(expected.statsTotal);
    expect(restored.snap.statsTotal).toBe(restored.recountTotal);
    expect(restored.snap.statsColors).toBe(restored.recountColors);
    expect(restored.outOfRange).toBe(0);
    expect(Number(restored.snap.totalBeadsText.replace(/\D/g, ''))).toBe(expected.statsTotal);

    // Making-assistant progress must derive from the restored grid, not any
    // pre-restore cache.
    await page.locator('#readyMakeBtn').click();
    await expect(page.locator('#makingAssistant')).toBeVisible();
    expect(Number(await page.locator('#makingProgressBar').getAttribute('aria-valuenow'))).toBe(0);
    await page.locator('#makingCompleteBtn').click();
    await expect
      .poll(async () => Number(await page.locator('#makingProgressBar').getAttribute('aria-valuenow')))
      .toBeGreaterThan(0);
  });
});
