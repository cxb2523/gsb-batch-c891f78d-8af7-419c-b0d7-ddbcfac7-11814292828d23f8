// Acceptance tests for the State size-state / screenshot rework.
//
// Run all tests (one fresh child process per test):
//   node tests/node/run-tests.js
// Run a single test in-process (used by the runner, or directly):
//   node tests/node/test-state-size.js <testName>
//
// Covers the four required scenarios:
//   1. screenshots after a normal resize match the current size
//   2. rapid consecutive resizes keep only the latest size
//   3. resize events before initialization (WASM not ready) do not error
//   4. a resize during a screenshot yields a result for the latest size

const {
  glvis,
  dom,
  mockEmglvis,
  flushTurns,
  assert,
  assertEqual,
  newState,
  pixelSize,
} = require("./harness");

const { setDevicePixelRatio, MockElement } = dom;
const { mock, holdModule, releaseModule } = mockEmglvis;

const tests = [
  {
    name: "initial construction records authoritative size state",
    async run() {
      setDevicePixelRatio(1);
      const state = newState(640, 480);
      assertEqual(state.logical_width_, 640, "logical width");
      assertEqual(state.logical_height_, 480, "logical height");
      assertEqual(state.pixel_ratio_, 1, "default pixel ratio");
      assertEqual(state.canvas_.width, 640, "canvas pixel width");
      assertEqual(state.canvas_.height, 480, "canvas pixel height");
      assertEqual(state.canvas_.style.width, "640px", "canvas style width");
      const snap = state._sizeSnapshot();
      assertEqual(snap.pixelWidth, 640, "snapshot pixel width");
      assertEqual(snap.generation, 0, "no resize yet -> generation 0");
    },
  },
  {
    name: "normal resize: renderer, canvas and screenshots all match",
    async run() {
      setDevicePixelRatio(2);
      const state = newState(100, 100);
      await state.setSize(150, 200);
      const [pw, ph] = pixelSize(150, 200, 2);

      assertEqual(state.logical_width_, 150, "logical width updated");
      assertEqual(state.logical_height_, 200, "logical height updated");
      assertEqual(state.pixel_width_, pw, "pixel width = floor(w*dpr)");
      assertEqual(state.pixel_height_, ph, "pixel height = floor(h*dpr)");
      assertEqual(state.canvas_.width, pw, "canvas width matches pixel size");
      assertEqual(state.canvas_.height, ph, "canvas height matches pixel size");

      const calls = mock.g._log.resizeWindow;
      assertEqual(calls.length, 1, "exactly one renderer resize");
      assertEqual(calls[0][0], 150, "renderer got logical width");
      assertEqual(calls[0][1], 200, "renderer got logical height");
      assert(mock.g._log.expose >= 1, "expose/redraw event sent");

      const can = await state.getScreenBufferAsCanvas();
      assertEqual(can.width, pw, "screenshot canvas width = current pixels");
      assertEqual(can.height, ph, "screenshot canvas height = current pixels");
      assertEqual(can.ctx2d.lastImageData.imdata.width, pw, "imdata width");
      assertEqual(can.ctx2d.lastImageData.imdata.height, ph, "imdata height");

      const b64 = await state.getPNGAsB64();
      const decoded = Buffer.from(b64, "base64").toString("binary");
      assert(
        decoded.startsWith(`PNG:${pw}x${ph}:`),
        `PNG payload (${decoded}) encodes current pixel size ${pw}x${ph}`
      );
    },
  },
  {
    name: "rapid consecutive resizes apply only the latest size",
    async run() {
      setDevicePixelRatio(1);
      const state = newState(100, 100);
      // fire a burst without awaiting any of them
      const p1 = state.setSize(110, 110);
      const p2 = state.setSize(120, 120);
      const p3 = state.setSize(130, 130);
      const p4 = state.setSize(140, 140);
      const latest = state.setSize(200, 300);
      await Promise.all([p1, p2, p3, p4, latest]);
      await flushTurns(2);

      assertEqual(state.logical_width_, 200, "final logical width");
      assertEqual(state.logical_height_, 300, "final logical height");
      assertEqual(state.canvas_.width, 200, "final canvas width");
      assertEqual(state.canvas_.height, 300, "final canvas height");

      const calls = mock.g._log.resizeWindow;
      // only the newest request reaches the renderer; intermediates no-op
      assertEqual(calls.length, 1, "only one renderer resize for the burst");
      assertEqual(calls[0][0], 200, "renderer final width");
      assertEqual(calls[0][1], 300, "renderer final height");

      const can = await state.getScreenBufferAsCanvas();
      assertEqual(can.width, 200, "screenshot after burst uses latest width");
      assertEqual(can.height, 300, "screenshot after burst uses latest height");
    },
  },
  {
    name: "resize before WASM initialization completes does not error",
    async run() {
      setDevicePixelRatio(1);
      holdModule();
      const state = newState(50, 60);
      // events arriving before the emglvis promise resolves, incl. duplicates
      const early = [
        state.setSize(70, 80),
        state.setSize(90, 100),
        state.setSize(110, 120),
      ];
      // authoritative/canvas state is already correct, renderer not ready
      assertEqual(state.canvas_.width, 110, "canvas already at latest width");
      assertEqual(state.canvas_.height, 120, "canvas already at latest height");

      let threw = null;
      const all = Promise.all(early).catch((e) => {
        threw = e;
      });
      releaseModule();
      await all;
      await flushTurns(3);
      assertEqual(threw, null, "no error from pre-init resizes");

      assertEqual(state.logical_width_, 110, "logical width settled");
      assertEqual(state.logical_height_, 120, "logical height settled");
      const calls = mock.g._log.resizeWindow;
      assertEqual(calls.length, 1, "single renderer resize once WASM ready");
      assertEqual(calls[0][0], 110, "renderer eventually got latest width");
      assertEqual(calls[0][1], 120, "renderer eventually got latest height");

      // a later resize still flows through the same, un-broken chain
      await state.setSize(130, 140);
      assertEqual(
        mock.g._log.resizeWindow.length,
        2,
        "post-init resize is applied too"
      );
      const after = mock.g._log.resizeWindow[1];
      assertEqual(after[0], 130, "post-init resize width works");
      assertEqual(after[1], 140, "post-init resize height works");
    },
  },
  {
    name: "resize during a screenshot retries and captures the latest size",
    async run() {
      setDevicePixelRatio(1);
      const state = newState(100, 100);

      // Hold renderer work so the screenshot's capture critical section is
      // genuinely blocked behind an in-flight resize when the new size lands.
      let releaseHeld;
      const held = new Promise((r) => {
        releaseHeld = r;
      });
      mock.g.onResize = () => held;

      // the first setSize's renderer task stays pending behind `held`
      const firstResize = state.setSize(100, 100);
      await flushTurns(1);

      // the screenshot queues behind the pending resize chain...
      const screenshotPromise = state.getScreenBufferAsCanvas();
      const pngPromise = state.getPNGAsB64();
      await flushTurns(1);

      // ...and a new size arrives while both captures are still waiting
      const secondResize = state.setSize(250, 180);
      await flushTurns(1);
      releaseHeld();
      await Promise.all([firstResize, secondResize]);

      const can = await screenshotPromise;
      assertEqual(can.width, 250, "screenshot canvas reflects resized width");
      assertEqual(can.height, 180, "screenshot canvas reflects resized height");
      assertEqual(state.pixel_width_, 250, "state pixel width is latest");
      assertEqual(
        can.ctx2d.lastImageData.imdata.width,
        250,
        "ImageData built at latest width"
      );

      // the PNG capture queued at the same time must also settle on 250x180
      const b64 = await pngPromise;
      const decoded = Buffer.from(b64, "base64").toString("binary");
      assert(
        decoded.startsWith("PNG:250x180:"),
        `PNG captured at latest pixel size, got ${decoded}`
      );

      // a resize after the captures settled is reflected on the next call,
      // proving the retry loop terminates and the chain stays usable
      mock.g.onResize = null;
      await state.setSize(320, 240);
      const b64b = await state.getPNGAsB64();
      const decodedB = Buffer.from(b64b, "base64").toString("binary");
      assert(
        decodedB.startsWith("PNG:320x240:"),
        `later screenshot uses the new size, got ${decodedB}`
      );
    },
  },
  {
    name: "PNG URL and saveScreenshot go through the size-safe path",
    async run() {
      setDevicePixelRatio(1);
      const state = newState(80, 90);
      await state.setSize(80, 90);
      const url = await state.getPNGURL();
      assert(
        url.startsWith("data:image/png;base64,"),
        `getPNGURL prefixes a data URI, got ${url}`
      );
      const first = Buffer.from(url.split(",")[1], "base64").toString("binary");
      assert(
        first.startsWith("PNG:80x90:"),
        `first PNG encodes the current size, got ${first}`
      );

      await state.setSize(177, 133);
      MockElement.lastClick = null;
      await state.saveScreenshot("shot.png");
      const link = MockElement.lastClick;
      assert(link !== null, "an <a> element was clicked");
      assertEqual(link.download, "shot.png", "download name preserved");
      const saved = Buffer.from(link.href.split(",")[1], "base64").toString(
        "binary"
      );
      assert(
        saved.startsWith("PNG:177x133:"),
        `saved href encodes the current pixel dimensions, got ${saved}`
      );
    },
  },
  {
    name: "display() restores size through the same setSize path",
    async run() {
      setDevicePixelRatio(1);
      const state = newState(160, 90);
      await state.display("mesh\nsome stream");
      assertEqual(
        mock.g._log.displayStream[0][1],
        160,
        "displayStream received logical width"
      );
      assertEqual(
        mock.g._log.displayStream[0][2],
        90,
        "displayStream received logical height"
      );
      const calls = mock.g._log.resizeWindow;
      assertEqual(calls.length, 1, "display triggers one restoring setSize");
      assertEqual(calls[0][0], 160, "post-display restore width via setSize");
      assertEqual(calls[0][1], 90, "post-display restore height via setSize");
      assertEqual(state.emsetup_, true, "visualization marked started");
    },
  },
  {
    name: "a failing renderer resize does not break later resizes",
    async run() {
      setDevicePixelRatio(1);
      const state = newState(40, 40);
      const boom = new Error("renderer unavailable");
      state.emglv_ = Promise.reject(boom);
      let rejectedWith = null;
      await state.setSize(41, 41).catch((e) => {
        rejectedWith = e;
      });
      assertEqual(rejectedWith, boom, "caller sees the rejection");

      // chain recovered: restore a working renderer and keep resizing
      state.emglv_ = Promise.resolve(mock.g);
      await state.setSize(42, 43);
      const calls = mock.g._log.resizeWindow;
      assertEqual(calls.length, 1, "later resize still reaches the renderer");
      assertEqual(calls[0][0], 42, "resize after failure: width");
      assertEqual(calls[0][1], 43, "resize after failure: height");
    },
  },
  {
    name: "device pixel ratio changes are reflected in pixel dimensions",
    async run() {
      setDevicePixelRatio(3);
      const state = newState(100, 100);
      await state.setSize(100, 100);
      assertEqual(state.pixel_ratio_, 3, "dpr recorded");
      assertEqual(state.pixel_width_, 300, "pixel width follows dpr");
      assertEqual(state.pixel_height_, 300, "pixel height follows dpr");
      assertEqual(state.canvas_.width, 300, "canvas backing store follows dpr");
      assertEqual(
        state.canvas_.style.width,
        "100px",
        "logical style unchanged"
      );
      const can = await state.getScreenBufferAsCanvas();
      assertEqual(can.width, 300, "screenshot matches high-dpr pixel width");
      assertEqual(can.height, 300, "screenshot matches high-dpr pixel height");
    },
  },
];

async function runOne(name) {
  const found = tests.find((t) => t.name === name);
  if (!found) {
    throw new Error(`unknown test: ${name}`);
  }
  await found.run();
}

if (require.main === module) {
  const only = process.argv[2];
  if (only) {
    runOne(only)
      .then(() => {
        console.log("PASS");
      })
      .catch((err) => {
        console.error(err && err.stack ? err.stack : err);
        process.exit(1);
      });
  } else {
    (async () => {
      for (const t of tests) {
        try {
          await t.run();
          console.log(`  PASS  ${t.name}`);
        } catch (err) {
          console.log(`  FAIL  ${t.name}`);
          console.log(`        ${err && err.stack ? err.stack : err}`);
          process.exitCode = 1;
        }
      }
    })();
  }
}

module.exports = { tests };
