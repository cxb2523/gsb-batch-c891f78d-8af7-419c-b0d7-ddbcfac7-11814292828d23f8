# GLVis size-state tests

Tests for the `State` size handling and screenshot changes in
[`src/index.js`](../../src/index.js). They run without the Git-LFS
emscripten build (`src/glvis.js`) by substituting a controllable mock of
the emglvis module, and they use no third-party dependencies — only Node
built-ins and a plain browser page.

## Node tests

```
node tests/node/run-tests.js
# or
npm test
```

Each test case runs in its own fresh child process, so module state, the mock
and the DOM globals cannot leak between cases. A single case can be run
directly in-process for debugging:

```
node tests/node/test-state-size.js "rapid consecutive resizes apply only the latest size"
```

Files:

- `mock-dom.js` — minimal `window` / `document` / `ImageData` / canvas mocks.
- `mock-emglvis.js` — mock of the emscripten module with a gateable factory
  and an `onResize` hook for interleaving work inside a renderer resize.
- `harness.js` — wires the mock into `src/index.js`'s UMD loader and provides
  the assertion helpers.
- `test-state-size.js` — the test cases (also executable standalone).
- `run-tests.js` — spawns one process per test case and summarizes results.

Covered acceptance scenarios:

1. screenshots after a normal resize match the current pixel size
   (`getScreenBufferAsCanvas`, `getPNGAsB64`, `getPNGURL`, `saveScreenshot`);
2. rapid consecutive resizes keep only the latest size (stale renderer
   requests become no-ops);
3. resize events before WASM initialization completes do not error and settle
   on the latest size once the module resolves;
4. a resize during a screenshot makes the capture retry and return pixels for
   the latest size, never an intermediate one.

## Browser test

Open `browser/index.test.html` through any static server, e.g.

```
python3 -m http.server 8000
# then visit http://localhost:8000/tests/browser/index.test.html
```

It loads the real `src/index.js` with an in-page emglvis mock and exercises
the `resize` / `orientationchange` / `fullscreenchange` event flow used by
`live/index.html`'s `updateCanvasSize`, including events fired before the
`State` is constructed.
