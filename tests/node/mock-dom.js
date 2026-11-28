// Minimal DOM / browser-global mocks for exercising src/index.js under Node
// without any external dependencies. Everything State touches at load time
// and during the resize/screenshot flows is covered here.

let dpr = 1;

function setDevicePixelRatio(value) {
  dpr = value;
}

class Mock2DContext {
  constructor(canvas) {
    this.canvas = canvas;
    this.lastImageData = null;
  }
  putImageData(imdata, x, y) {
    this.lastImageData = { imdata, x, y };
  }
}

class MockElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.style = {};
    this.children = [];
    this.listeners = {};
    this.width = 300;
    this.height = 150;
    this.oncontextmenu = null;
    this.innerHTML = "";
    this.id = "";
    this.download = "";
    this.href = "";
  }
  append(child) {
    this.children.push(child);
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  getContext(kind) {
    if (kind !== "2d") {
      return null;
    }
    if (!this.ctx2d) {
      this.ctx2d = new Mock2DContext(this);
    }
    return this.ctx2d;
  }
  click() {
    MockElement.lastClick = this;
  }
  focus() {}
}

class MockImageData {
  constructor(data, width, height) {
    if (!(data instanceof Uint8ClampedArray)) {
      throw new Error("ImageData expects Uint8ClampedArray");
    }
    if (data.length !== width * height * 4) {
      throw new Error(
        `ImageData size mismatch: got ${data.length} bytes for ` +
          `${width}x${height} (expected ${width * height * 4})`
      );
    }
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

const documentMock = {
  documentElement: { clientWidth: 1024, clientHeight: 768 },
  createElement(tag) {
    return new MockElement(tag);
  },
  listeners: {},
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  },
};

function installGlobals() {
  global.window = {
    devicePixelRatio: dpr,
    crypto: {
      getRandomValues(arr) {
        for (let i = 0; i < arr.length; i++) {
          arr[i] = i + 1;
        }
        return arr;
      },
    },
    requestAnimationFrame(fn) {
      // do not run the render loop in tests
      return 0;
    },
    open() {
      return { location: { href: "" } };
    },
  };
  // keep devicePixelRatio live with setDevicePixelRatio
  Object.defineProperty(global.window, "devicePixelRatio", {
    get() {
      return dpr;
    },
    configurable: true,
  });
  global.document = documentMock;
  global.ImageData = MockImageData;
  global.btoa = (s) => Buffer.from(s, "binary").toString("base64");
  global.atob = (s) => Buffer.from(s, "base64").toString("binary");
  global.alert = () => {};
}

module.exports = {
  installGlobals,
  setDevicePixelRatio,
  MockElement,
  MockImageData,
  documentMock,
};
