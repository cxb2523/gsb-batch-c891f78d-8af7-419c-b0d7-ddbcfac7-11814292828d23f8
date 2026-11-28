# Reproducing / Verifying

The race described in the issue — asynchronous erase commits colliding with
immediate offscreen transparency detection, plus uncancelable worker requests —
is covered by an automated test suite instead of manual clicking.

## Run the tests

From the repository root:

```bash
npm install
npm test          # one-shot `vitest run`
npm run test:watch
```

## What is covered

### `packages/fabric/test/ErasePipeline.test.ts`
The serial, cancelable `commit → transparent detection → removal` chain:

- **normal erase** — fully transparent objects are removed, objects with
  remaining pixels are kept;
- **serial execution** — a later commit never starts before an earlier chain
  settles, so a snapshot can never read a half-applied clipping state;
- **fast consecutive erases** — starting a new stroke supersedes the previous
  chain; the stale chain's late "transparent" verdict does **not** remove
  anything, only the latest chain's result takes effect;
- **cancel while queued** — a chain canceled before it runs never commits and
  never removes;
- **tool switch / unmount** — `cancel()` + `dispose()` abort pending worker
  checks and a disposed pipeline rejects all later work without removing;
- **dead/unresponsive worker** — a check that fails but can fall back settles
  the chain instead of hanging, and the canvas stays operable;
- **unrecoverable check failure** — the chain ends as `failed` and removes
  nothing;
- **commit failure** — no object is removed (no half-erased state) and the
  serial queue keeps working for the next stroke;
- **nested objects** are removed from their parent group, not the canvas.

### `packages/fabric/test/isTransparent.test.ts`
The worker-backed transparency RPC:

- worker success, foreign-message filtering;
- immediate and mid-flight `AbortSignal` cancelation with full
  listener/timer cleanup;
- worker `error` and **timeout** fall back to a fresh main-thread snapshot
  (the transferred buffer is detached, so it is re-snapshotted);
- `fallback: 'throw'` rejects rather than hanging;
- an abort is never silently turned into a fallback;
- `postMessage` throwing (terminated worker) is recovered.

### `packages/fabric/test/EraserBrush.test.ts`
The atomic, cancelable `EraserBrush.commit`:

- every target receives a `ClippingGroup`;
- works without a signal (backwards compatible);
- aborting before application leaves every target untouched;
- a clone failure rejects and leaves every target untouched.

### `packages/app/src/useIsTransparentWorker.test.tsx`
The React worker hook lifecycle: dispatch/verdict, unmount terminates the
worker and aborts pending checks, caller-signal abort, and lazy worker
re-creation.

## Manual smoke test

```bash
npm run dev -w @erase2d/app
```

1. Select the **erase** tool and fully erase an object — it disappears;
   partially erase another — it remains.
2. Scrub quickly with several overlapping strokes — only the final state is
   applied and no object is removed by a stale detection.
3. Switch tools (or unmount the canvas) mid-detection — pending checks are
   canceled and nothing is removed afterward.
