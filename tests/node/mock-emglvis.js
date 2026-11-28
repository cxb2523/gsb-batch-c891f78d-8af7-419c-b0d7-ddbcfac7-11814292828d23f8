// Controllable mock of the emscripten glvis module (src/glvis.js, which is
// stored in Git LFS and unavailable in a plain checkout). The factory
// emglvis() returns a Promise resolving to a mock `g` exposing every method
// State calls. `holdModule()` blocks that promise until `releaseModule()`
// is called, to simulate a slow WASM startup.

let pendingGate = null;
let releaseFn = null;

function holdModule() {
  pendingGate = new Promise((r) => {
    releaseFn = r;
  });
}

function releaseModule() {
  const r = releaseFn;
  pendingGate = null;
  releaseFn = null;
  r();
}

function createMockGlvis() {
  const log = {
    resizeWindow: [],
    expose: 0,
    screenBufferCalls: 0,
    pngCalls: 0,
    displayStream: [],
    updateStream: [],
  };

  function makeRGBA(width, height, seed) {
    const bytes = new Uint8Array(width * height * 4);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (i + seed) & 0xff;
    }
    return bytes;
  }

  const g = {
    _log: log,
    // pixel dimensions the renderer currently holds; resized via
    // resizeWindow(width, height) which receives the *logical* size, while
    // the real GL backing store additionally scales by the canvas dpr
    _size: { width: 1, height: 1, dpr: 1 },
    StringArray: class {
      constructor() {
        this.items = [];
      }
      push_back(s) {
        this.items.push(s);
      }
      delete() {}
    },
    setKeyboardListeningElementId() {},
    setCanvasId() {},
    resizeWindow(width, height) {
      log.resizeWindow.push([width, height]);
      this._size = {
        width,
        height,
        dpr: (typeof window !== "undefined" && window.devicePixelRatio) || 1,
      };
      // optional hook so a test can hold renderer work mid-flight and
      // interleave another operation against the serialized resize chain
      if (typeof this.onResize === "function") {
        return this.onResize(width, height);
      }
    },
    sendExposeEvent() {
      log.expose += 1;
    },
    iterVisualization() {},
    displayStream(data, width, height) {
      log.displayStream.push([data, width, height]);
      return 0;
    },
    updateStream(data) {
      log.updateStream.push(data);
      return 0;
    },
    displayParallelStreams(streams) {
      return 0;
    },
    updateParallelStreams(streams) {
      return 0;
    },
    processKey() {},
    processKeys() {},
    getHelpString() {
      return "help";
    },
    getScreenBuffer(flip_y) {
      log.screenBufferCalls += 1;
      // emulate the real GL buffer: one RGBA byte per backing-store pixel
      const pw = Math.floor(this._size.width * this._size.dpr);
      const ph = Math.floor(this._size.height * this._size.dpr);
      return makeRGBA(pw, ph, log.screenBufferCalls);
    },
    getPNGByteArray() {
      log.pngCalls += 1;
      // encode the current pixel dimensions as a tiny fake PNG payload so
      // tests can decode which size a screenshot was taken at
      const pw = Math.floor(this._size.width * this._size.dpr);
      const ph = Math.floor(this._size.height * this._size.dpr);
      const payload = `PNG:${pw}x${ph}:`;
      const bytes = new Uint8Array(payload.length);
      for (let i = 0; i < payload.length; i++) {
        bytes[i] = payload.charCodeAt(i);
      }
      return bytes;
    },
  };

  return { g, log };
}

const instance = createMockGlvis();

// emglvis() factory, matching the shape of the real LFS module
function emglvis() {
  if (pendingGate) {
    return pendingGate.then(() => instance.g);
  }
  return Promise.resolve(instance.g);
}

// restore the mock to a pristine state. The runner gives every test its own
// process, so this is mostly defensive; it also releases a forgotten gate.
async function resetMock() {
  if (pendingGate) {
    releaseModule();
  }
  instance.log.resizeWindow = [];
  instance.log.expose = 0;
  instance.log.screenBufferCalls = 0;
  instance.log.pngCalls = 0;
  instance.log.displayStream = [];
  instance.log.updateStream = [];
  instance.g._size = { width: 640, height: 480, dpr: 1 };
  instance.g.onResize = null;
}

module.exports = emglvis;
module.exports.mock = instance;
module.exports.holdModule = holdModule;
module.exports.releaseModule = releaseModule;
module.exports.resetMock = resetMock;
