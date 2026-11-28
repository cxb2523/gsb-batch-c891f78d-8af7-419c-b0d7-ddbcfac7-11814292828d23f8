/**
 * Verifiable lifecycle and consistency primitives for image-to-pattern
 * conversions and local draft recovery.
 *
 * Everything in this module is pure (no DOM, no Worker, no storage) so the
 * same versioning and validation rules can be exercised by Node unit tests
 * and by the browser application without divergence.
 */

/**
 * Monotonic issuer for conversion ids.
 *
 * Every conversion attempt (new image, grid tweak, palette change, manual
 * re-run) takes a fresh, strictly increasing id. Consumers compare the id of
 * a result against {@link ConversionRegistry#current} before touching any
 * shared state (canvas, material stats, exports, drafts): only the newest id
 * is allowed to write.
 */
export class ConversionRegistry {
  constructor() {
    this._current = 0;
    this._latestSettled = 0;
    // Pending, not-yet-cancelled generations. Cancelling removes the record
    // here (it can never settle successfully) and remembers the id separately.
    this._active = new Map();
    this._cancelled = new Set();
  }

  /** Allocate and register the next conversion id. */
  start() {
    // Every still-pending older generation is superseded: it can never be the
    // current result, so move it out of the active set instead of leaving a
    // phantom "in progress" entry whose worker may already be terminated.
    for (const id of this._active.keys()) this._cancelled.add(id);
    this._active.clear();
    this._current += 1;
    const id = this._current;
    this._active.set(id, { settled: false });
    return id;
  }

  /** Ids ever issued, newest first (mostly useful in tests/debug output). */
  get current() {
    return this._current;
  }

  has(id) {
    return this._active.has(id);
  }

  /** True while this id is the newest one ever issued and still pending. */
  isCurrent(id) {
    return id === this._current && this._active.has(id);
  }

  /** A newer conversion superseded this one, it was cancelled, or it settled. */
  isStale(id) {
    return !this._active.has(id);
  }

  isCancelled(id) {
    return this._cancelled.has(id);
  }

  /**
   * Mark an id cancelled and drop it from the active set. A cancelled
   * generation can never settle successfully, so keeping it in `pendingIds`
   * would falsely report a conversion as still in progress.
   */
  cancel(id) {
    if (this._active.has(id)) {
      this._cancelled.add(id);
      this._active.delete(id);
    }
    return this.isStale(id);
  }

  /**
   * Finish an id. Returns true when the result may be applied, false when the
   * id was cancelled/superseded and its result must be dropped.
   */
  settle(id, { cancelled = false } = {}) {
    const record = this._active.get(id);
    if (!record) return false;
    if (cancelled) {
      this._cancelled.add(id);
      this._active.delete(id);
      return false;
    }
    record.settled = true;
    this._active.delete(id);
    const accepted = id === this._current;
    if (accepted) this._latestSettled = id;
    return accepted;
  }

  /** Ids still awaiting a settle()/cancel() call. */
  pendingIds() {
    return [...this._active.keys()];
  }

  /** Newest id whose result was actually accepted, or 0 when none has yet. */
  get latestSettled() {
    return this._latestSettled;
  }
}

/**
 * Re-issue guard for side-effecting operations (exports, material lists,
 * draft persistence). The gate opens only for the currently accepted
 * conversion generation, so a worker that resolves after cancellation or
 * after a newer conversion started can never trigger exports or saves.
 */
export class GenerationGate {
  constructor() {
    this._accepted = 0;
  }

  /** Record that generation `id` produced the authoritative pattern. */
  accept(id) {
    if (Number.isInteger(id) && id > this._accepted) this._accepted = id;
    return this._accepted;
  }

  /** True when `id` is still the newest accepted generation. */
  allows(id) {
    return Number.isInteger(id) && id > 0 && id === this._accepted;
  }

  get accepted() {
    return this._accepted;
  }
}

/**
 * Recount material usage directly from a grid. Recovery and conversion must
 * recompute from the same grid instead of reusing cached counters, otherwise
 * stats, color filters and the "make by color" progress can describe an
 * older pattern. Indices outside the palette are counted as empty cells and
 * reported instead of silently rendered.
 */
export function computeGridStats(grid, paletteLength) {
  const counts = new Map();
  let total = 0;
  const outOfRange = [];
  const length = grid?.length ?? 0;
  for (let i = 0; i < length; i += 1) {
    const value = grid[i];
    if (value === null || value === undefined || value < 0) continue;
    if (!Number.isInteger(value) || value >= paletteLength) {
      outOfRange.push({ index: i, value });
      continue;
    }
    counts.set(value, (counts.get(value) || 0) + 1);
    total += 1;
  }
  return { counts, total, empty: length - total - outOfRange.length, outOfRange };
}

export const PROJECT_RECORD_TYPES = Object.freeze(['bead-grid-studio']);
export const SUPPORTED_PROJECT_VERSIONS = Object.freeze([1, 2]);
export const DIMENSION_MIN = 4;
export const DIMENSION_MAX = 160;

/** Normalize the palette identity carried by a project, tolerating the
 *  `{palette:{id}}` object shape emitted by external runtimes. */
export function projectPaletteId(project) {
  if (typeof project?.paletteProvider === 'string' && project.paletteProvider) {
    return project.paletteProvider;
  }
  if (project?.palette && typeof project.palette === 'object') return project.palette.id || null;
  if (typeof project?.palette === 'string') return project.palette;
  return null;
}

/**
 * Validate a parsed project/draft record against the running palette.
 *
 * Returns `{ok:true, cols, rows, codes}` on success. On failure returns
 * `{ok:false, reason}` where reason is one of:
 *  - 'shape'       not a bead-grid-studio record / unsupported version
 *  - 'dimensions'  grid size missing, out of range, or cells length mismatch
 *  - 'palette'     palette identity does not match the active provider
 *  - 'color'       one or more cell codes are absent from the active palette
 *
 * The function never throws and never mutates its input, so callers can keep
 * the current UI intact and surface a readable message.
 */
export function validateProjectRecord(project, { paletteCodes, paletteProviderId } = {}) {
  const fail = (reason) => ({ ok: false, reason });
  if (!project || typeof project !== 'object') return fail('shape');
  if (!PROJECT_RECORD_TYPES.includes(project.type)) return fail('shape');
  if (!SUPPORTED_PROJECT_VERSIONS.includes(project.version)) return fail('shape');

  const { cols, rows } = project.grid || {};
  if (!Number.isInteger(cols) || !Number.isInteger(rows)
    || cols < DIMENSION_MIN || cols > DIMENSION_MAX
    || rows < DIMENSION_MIN || rows > DIMENSION_MAX) {
    return fail('dimensions');
  }
  const cells = project.grid?.cells;
  if (!Array.isArray(cells) || cells.length !== cols * rows) return fail('dimensions');

  // Version 2 records are bound to a concrete palette provider. A mismatched
  // or missing identity means the color codes below cannot be trusted, so the
  // draft is rejected before any out-of-range index reaches the canvas.
  if (project.version === 2 && paletteProviderId) {
    const paletteId = projectPaletteId(project);
    if (!paletteId || paletteId !== paletteProviderId) return fail('palette');
  }

  const allowed = new Set(paletteCodes || []);
  for (let i = 0; i < cells.length; i += 1) {
    const code = cells[i];
    if (code === null) continue;
    if (typeof code !== 'string' || !allowed.has(code)) {
      return fail('color');
    }
  }
  return { ok: true, cols, rows, codes: cells };
}

/** Map validated color codes onto palette indices; null cells become -1. */
export function cellsToIndices(codes, colorCodeToIndex) {
  const indices = new Int16Array(codes.length);
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    indices[i] = code === null ? -1 : colorCodeToIndex.get(code);
  }
  return indices;
}
