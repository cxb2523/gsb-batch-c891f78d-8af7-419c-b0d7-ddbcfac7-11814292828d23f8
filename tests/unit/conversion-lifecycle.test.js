import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ConversionRegistry,
  GenerationGate,
  computeGridStats,
  projectPaletteId,
  validateProjectRecord,
  cellsToIndices,
} from '../../src/core/conversion-lifecycle.js';

const PALETTE_CODES = ['H1', 'H2', 'H7', 'F5'];
const PROVIDER = 'mard-compatible-base-221';

function validProject(overrides = {}) {
  return {
    type: 'bead-grid-studio',
    version: 2,
    paletteProvider: PROVIDER,
    palette: PROVIDER,
    grid: { cols: 4, rows: 4, cells: ['H7', 'F5', null, 'H2', 'H7', null, 'H1', 'F5', null, 'H2', 'H7', null, 'H1', 'F5', 'H2', null] },
    ...overrides,
  };
}

test('ConversionRegistry hands out strictly increasing generation ids', () => {
  const registry = new ConversionRegistry();
  assert.equal(registry.current, 0);
  const first = registry.start();
  const second = registry.start();
  const third = registry.start();
  assert.deepEqual([first, second, third], [1, 2, 3]);
  assert.equal(registry.current, 3);
});

test('only the newest pending generation is current; older ones are stale', () => {
  const registry = new ConversionRegistry();
  const first = registry.start();
  const second = registry.start();
  assert.equal(registry.isCurrent(second), true);
  assert.equal(registry.isStale(first), true);
  assert.equal(registry.isCurrent(first), false);
});

test('cancelled generations can never settle successfully', () => {
  const registry = new ConversionRegistry();
  const id = registry.start();
  registry.cancel(id);
  assert.equal(registry.isCancelled(id), true);
  assert.equal(registry.isStale(id), true);
  assert.equal(registry.settle(id), false);
  // A settled id is gone and therefore stale forever.
  assert.equal(registry.isStale(id), true);
  assert.deepEqual(registry.pendingIds(), []);
});

test('a generation superseded by a newer start must be dropped at settle time', () => {
  const registry = new ConversionRegistry();
  const first = registry.start();
  registry.start();
  assert.equal(registry.settle(first), false);
  assert.equal(registry.latestSettled, 0);
});

test('only the current generation settles as accepted and records the latest success', () => {
  const registry = new ConversionRegistry();
  registry.start();
  const current = registry.start();
  assert.equal(registry.settle(current), true);
  assert.equal(registry.latestSettled, current);
  // Late completion of an already-settled id is rejected.
  assert.equal(registry.settle(current), false);
});

test('a current generation that errors is settled as cancelled and never becomes latestSettled', () => {
  const registry = new ConversionRegistry();
  const id = registry.start();
  // Timeout / worker error path: settle with cancelled:true even though it is
  // still the newest id. It must not be recorded as an accepted success.
  assert.equal(registry.settle(id, { cancelled: true }), false);
  assert.equal(registry.latestSettled, 0);
  assert.equal(registry.isStale(id), true);
  assert.deepEqual(registry.pendingIds(), []);

  // A later successful conversion becomes the first accepted generation.
  const next = registry.start();
  assert.equal(registry.settle(next), true);
  assert.equal(registry.latestSettled, next);
});

test('rapid sequential starts keep exactly one current generation', () => {
  const registry = new ConversionRegistry();
  let last = 0;
  for (let i = 0; i < 10; i += 1) last = registry.start();
  assert.equal(last, 10);
  // Only the newest generation remains pending; every older one was
  // superseded and removed from the active set on the following start().
  assert.deepEqual(registry.pendingIds(), [10]);
  for (let id = 1; id < 10; id += 1) {
    assert.equal(registry.isStale(id), true);
    assert.equal(registry.isCancelled(id), true);
  }
  assert.equal(registry.isCurrent(10), true);
  assert.equal(registry.settle(10), true);
  assert.deepEqual(registry.pendingIds(), []);
});

test('cancel-only callers never leave a phantom pending generation', () => {
  const registry = new ConversionRegistry();
  const id = registry.start();
  registry.cancel(id);
  assert.deepEqual(registry.pendingIds(), []);
  // Starting a fresh generation after cancellation does not resurrect the
  // cancelled record.
  const next = registry.start();
  assert.deepEqual(registry.pendingIds(), [next]);
  assert.equal(registry.isCurrent(next), true);
});

test('GenerationGate only admits side effects for the accepted generation', () => {
  const gate = new GenerationGate();
  gate.accept(1);
  assert.equal(gate.allows(1), true);
  assert.equal(gate.allows(2), false);
  // A stale worker (generation 1) finishing after generation 2 is accepted is blocked.
  gate.accept(2);
  assert.equal(gate.allows(1), false);
  assert.equal(gate.allows(2), true);
  // Ids must be positive integers.
  assert.equal(gate.allows(0), false);
  assert.equal(gate.allows(-1), false);
  assert.equal(gate.allows(1.5), false);
});

test('computeGridStats recounts material usage from the grid with no cached state', () => {
  const grid = Int16Array.from([0, 1, 1, -1, 2, -1]);
  const stats = computeGridStats(grid, 3);
  assert.equal(stats.total, 4);
  assert.equal(stats.empty, 2);
  assert.deepEqual([...stats.counts.entries()].sort(), [[0, 1], [1, 2], [2, 1]]);
  assert.deepEqual(stats.outOfRange, []);

  // Recomputing on a replaced grid yields the new counts, never stale ones.
  const next = computeGridStats(Int16Array.from([2, 2, 2, -1, -1, -1]), 3);
  assert.equal(next.total, 3);
  assert.equal(next.counts.get(2), 3);
  assert.equal(next.counts.has(1), false);
});

test('computeGridStats reports out-of-range indices instead of silently rendering them', () => {
  const grid = Int16Array.from([0, 99, -1, 5]);
  const stats = computeGridStats(grid, 3);
  assert.equal(stats.total, 1);
  assert.equal(stats.outOfRange.length, 2);
  assert.deepEqual(stats.outOfRange.map((entry) => entry.index), [1, 3]);
});

test('projectPaletteId accepts both the string provider and the nested palette object', () => {
  assert.equal(projectPaletteId({ paletteProvider: PROVIDER }), PROVIDER);
  assert.equal(projectPaletteId({ palette: PROVIDER }), PROVIDER);
  assert.equal(projectPaletteId({ palette: { id: PROVIDER } }), PROVIDER);
  assert.equal(projectPaletteId({ palette: {} }), null);
  assert.equal(projectPaletteId({}), null);
});

test('a well-formed draft validates and round-trips through code/index mapping', () => {
  const result = validateProjectRecord(validProject(), { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER });
  assert.equal(result.ok, true);
  assert.deepEqual([result.cols, result.rows], [4, 4]);
  const codeToIndex = new Map(PALETTE_CODES.map((code, index) => [code, index]));
  const indices = cellsToIndices(result.codes, codeToIndex);
  assert.deepEqual([...indices], [2, 3, -1, 1, 2, -1, 0, 3, -1, 1, 2, -1, 0, 3, 1, -1]);
});

test('damaged or wrong-typed records are rejected with shape/dimension reasons', () => {
  assert.equal(validateProjectRecord(null, { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER }).reason, 'shape');
  assert.equal(validateProjectRecord({}, { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER }).reason, 'shape');
  assert.equal(
    validateProjectRecord(validProject({ type: 'other' }), { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER }).reason,
    'shape',
  );
  assert.equal(
    validateProjectRecord(validProject({ version: 99 }), { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER }).reason,
    'shape',
  );
  const badDimensions = validateProjectRecord(
    validProject({ grid: { cols: 4, rows: 4, cells: ['H7'] } }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(badDimensions.reason, 'dimensions');
  const minimalValid = validateProjectRecord(
    validProject({ grid: { cols: 4, rows: 4, cells: new Array(16).fill(null) } }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(minimalValid.ok, true);
  const tooBig = validateProjectRecord(
    validProject({ grid: { cols: 200, rows: 2, cells: new Array(400).fill(null) } }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(tooBig.reason, 'dimensions');
});

test('a draft from another palette provider is rejected before color lookup', () => {
  const mismatched = validateProjectRecord(
    validProject({ paletteProvider: 'unknown-palette', palette: 'unknown-palette' }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.reason, 'palette');

  const missingIdentity = validateProjectRecord(
    validProject({ paletteProvider: undefined, palette: undefined }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(missingIdentity.reason, 'palette');
});

test('unknown cell color codes are rejected rather than rendered out of bounds', () => {
  const unknownCells = ['H7', 'ZZ9', null, 'H2', null, null, null, null, null, null, null, null, null, null, null, null];
  const result = validateProjectRecord(
    validProject({ grid: { cols: 4, rows: 4, cells: unknownCells } }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'color');

  const nonStringCells = ['H7', 42, null, 'H2', null, null, null, null, null, null, null, null, null, null, null, null];
  const nonString = validateProjectRecord(
    validProject({ grid: { cols: 4, rows: 4, cells: nonStringCells } }),
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(nonString.reason, 'color');
});

test('legacy v1 records skip the provider identity check but still validate color codes', () => {
  const legacy = validProject({
    version: 1,
    palette: 'universal-screen-64-v1',
    paletteProvider: undefined,
  });
  const result = validateProjectRecord(legacy, { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER });
  assert.equal(result.ok, true);
  const badLegacyCells = ['H7', 'NOPE', null, 'H2', null, null, null, null, null, null, null, null, null, null, null, null];
  const unknownLegacy = validateProjectRecord(
    { ...legacy, grid: { cols: 4, rows: 4, cells: badLegacyCells } },
    { paletteCodes: PALETTE_CODES, paletteProviderId: PROVIDER },
  );
  assert.equal(unknownLegacy.reason, 'color');
});
