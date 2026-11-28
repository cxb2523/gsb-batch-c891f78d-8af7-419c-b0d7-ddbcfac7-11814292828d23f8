// Verification for the bucket tool fill styles and right-click erase state.
// Run with: node test/bucket_tool.test.mjs
// Uses a locally constructed 64x64 skin canvas (stubbed OffscreenCanvas); no
// network or browser required.

// --- Browser global stubs (must be installed before importing src modules) ---

if (typeof globalThis.navigator === "undefined" || typeof globalThis.navigator.platform !== "string") {
  Object.defineProperty(globalThis, "navigator", {
    value: { platform: "Node", userAgent: "node" },
    configurable: true,
    writable: true,
  });
}

class StubContext2D {
  constructor(canvas) {
    this.canvas = canvas;
    this._data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
  }

  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
      const src = ((y + row) * this.canvas.width + x) * 4;
      data.set(this._data.subarray(src, src + w * 4), row * w * 4);
    }
    return { data, width: w, height: h };
  }

  putImageData(imageData, x, y) {
    const { data, width: w, height: h } = imageData;
    for (let row = 0; row < h; row++) {
      const dst = ((y + row) * this.canvas.width + x) * 4;
      this._data.set(data.subarray(row * w * 4, (row + 1) * w * 4), dst);
    }
  }

  clearRect(x, y, w, h) {
    for (let row = y; row < y + h; row++) {
      const start = (row * this.canvas.width + x) * 4;
      this._data.fill(0, start, start + w * 4);
    }
  }

  drawImage() {}
}

class StubOffscreenCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }

  getContext() {
    return (this._ctx ??= new StubContext2D(this));
  }
}

if (typeof globalThis.OffscreenCanvas === "undefined") {
  globalThis.OffscreenCanvas = StubOffscreenCanvas;
}

// --- Imports under test ---

const { default: BucketTool } = await import("../src/editor/tools/toolset/bucket_tool.js");
const { default: CanvasHelper } = await import("../src/editor/tools/canvas_helper.js");
const { default: Color } = await import("color");

// --- Helpers ---

const RED = new Color("#ff0000");
const GREEN = new Color("#00ff00");
const BLUE = new Color("#0000ff");

function makeConfig(overrides = {}) {
  const values = {
    fillStyle: "fill-cube-connected",
    bucketErase: false,
    camo: false,
    blend: false,
    ...overrides,
  };

  return {
    get: (key, fallback) => (key in values ? values[key] : fallback),
    set: (key, value) => { values[key] = value; },
    getColor: () => new Color(GREEN.hex()),
    _values: values,
  };
}

function makeToolData(texture, point, { button = 1, variant = "classic" } = {}) {
  return {
    texture,
    variant,
    button,
    getCoords: () => point,
  };
}

function fillRect(texture, x0, y0, w, h, color) {
  for (let x = x0; x < x0 + w; x++) {
    for (let y = y0; y < y0 + h; y++) {
      texture.putPixel({ x, y }, color);
    }
  }
}

function pixelIs(texture, x, y, color, what) {
  const pixel = texture.getPixel({ x, y });
  const match =
    Math.abs(pixel.red() - color.red()) <= 3 &&
    Math.abs(pixel.green() - color.green()) <= 3 &&
    Math.abs(pixel.blue() - color.blue()) <= 3 &&
    Math.abs(pixel.alpha() - color.alpha()) <= 0.05;
  assert(match, `${what}: pixel (${x},${y}) expected ${color.hexa()} got ${pixel.hexa()}`);
}

const TRANSPARENT = new Color("#000000").alpha(0);

// Head base cube region (classic): x 0..31, y 0..15. Front face: x 8..15, y 8..15.
function headCubeTexture() {
  const texture = new CanvasHelper();
  fillRect(texture, 0, 0, 32, 16, RED);
  return texture;
}

let failures = 0;
function assert(condition, message) {
  if (condition) {
    console.log(`  ok - ${message}`);
  } else {
    failures++;
    console.error(`  FAIL - ${message}`);
  }
}

function test(name, fn) {
  console.log(`\n${name}`);
  fn();
}

// --- Fill style tests (64x64 classic skin canvas) ---

test("fill-face-connected: fills only connected same-color pixels on the current face", () => {
  const config = makeConfig({ fillStyle: "fill-face-connected" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();

  tool.down(makeToolData(texture, { x: 10, y: 10 }));

  pixelIs(texture, 10, 10, GREEN, "clicked front face pixel filled");
  pixelIs(texture, 8, 8, GREEN, "front face corner filled");
  pixelIs(texture, 15, 15, GREEN, "front face opposite corner filled");
  pixelIs(texture, 10, 4, RED, "top face (same cube, other face) untouched");
  pixelIs(texture, 2, 10, RED, "left face untouched");
  pixelIs(texture, 24, 10, RED, "back face untouched");
  pixelIs(texture, 20, 20, TRANSPARENT, "outside cube untouched");
});

test("fill-face-connected: blocked by differently colored pixels inside the face", () => {
  const config = makeConfig({ fillStyle: "fill-face-connected" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();
  // Wall off the right half of the front face with blue.
  fillRect(texture, 12, 8, 1, 8, BLUE);

  tool.down(makeToolData(texture, { x: 10, y: 10 }));

  pixelIs(texture, 10, 10, GREEN, "left side of wall filled");
  pixelIs(texture, 12, 10, BLUE, "wall pixel unchanged");
  pixelIs(texture, 14, 10, RED, "right side of wall not reached");
});

test("fill-cube-connected: fills connected same-color pixels across all faces of the cube", () => {
  const config = makeConfig({ fillStyle: "fill-cube-connected" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();

  tool.down(makeToolData(texture, { x: 10, y: 10 }));

  pixelIs(texture, 10, 10, GREEN, "front face filled");
  pixelIs(texture, 10, 4, GREEN, "top face filled");
  pixelIs(texture, 2, 10, GREEN, "left face filled");
  pixelIs(texture, 24, 10, GREEN, "back face filled");
  pixelIs(texture, 30, 15, GREEN, "back face far corner filled");
  pixelIs(texture, 20, 20, TRANSPARENT, "other body part untouched");
});

test("fill-face-replace: fills the whole current face, ignoring color differences", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();
  texture.putPixel({ x: 9, y: 9 }, BLUE);

  tool.down(makeToolData(texture, { x: 10, y: 10 }));

  pixelIs(texture, 10, 10, GREEN, "clicked pixel filled");
  pixelIs(texture, 9, 9, GREEN, "different-colored pixel inside face replaced");
  pixelIs(texture, 8, 8, GREEN, "face corner filled");
  pixelIs(texture, 15, 15, GREEN, "face opposite corner filled");
  pixelIs(texture, 10, 4, RED, "top face untouched");
  pixelIs(texture, 24, 10, RED, "back face untouched");
});

test("fill-cube-replace: fills the whole cube, ignoring color differences", () => {
  const config = makeConfig({ fillStyle: "fill-cube-replace" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();
  texture.putPixel({ x: 9, y: 9 }, BLUE);
  texture.putPixel({ x: 10, y: 4 }, BLUE);

  tool.down(makeToolData(texture, { x: 10, y: 10 }));

  pixelIs(texture, 10, 10, GREEN, "front face filled");
  pixelIs(texture, 9, 9, GREEN, "obstacle on front face replaced");
  pixelIs(texture, 10, 4, GREEN, "obstacle on top face replaced");
  pixelIs(texture, 2, 10, GREEN, "left face filled");
  pixelIs(texture, 24, 10, GREEN, "back face filled");
  pixelIs(texture, 20, 20, TRANSPARENT, "other body part untouched");
  pixelIs(texture, 2, 2, RED, "unused texture strip not filled");
  pixelIs(texture, 28, 2, RED, "unused texture strip not filled");
});

test("fill-face-replace: uses the UV map for overlay faces", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace" });
  const tool = new BucketTool(config);
  const texture = new CanvasHelper();

  // head_overlay_front (classic): x 40..47, y 8..15
  tool.down(makeToolData(texture, { x: 44, y: 12 }));

  pixelIs(texture, 40, 8, GREEN, "overlay face corner filled");
  pixelIs(texture, 47, 15, GREEN, "overlay face opposite corner filled");
  pixelIs(texture, 44, 4, TRANSPARENT, "overlay top face untouched");
  pixelIs(texture, 10, 10, TRANSPARENT, "base front face untouched");
});

test("fill-face-replace: uses the slim UV map for the slim variant", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace" });
  const tool = new BucketTool(config);
  const texture = new CanvasHelper();

  // arm_right_base_front (slim): x 44..46, y 20..31 (3px wide; classic would be 4px)
  tool.down(makeToolData(texture, { x: 45, y: 25 }, { variant: "slim" }));

  pixelIs(texture, 44, 20, GREEN, "slim arm front corner filled");
  pixelIs(texture, 46, 31, GREEN, "slim arm front opposite corner filled");
  pixelIs(texture, 47, 25, TRANSPARENT, "neighboring face untouched (slim arm is 3px wide)");
});

test("replace-color: replaces all same-color pixels on the whole canvas", () => {
  const config = makeConfig({ fillStyle: "replace-color" });
  const tool = new BucketTool(config);
  const texture = new CanvasHelper();
  texture.putPixel({ x: 1, y: 17 }, RED);   // unused texture region
  texture.putPixel({ x: 40, y: 4 }, RED);   // head overlay top
  texture.putPixel({ x: 20, y: 20 }, RED);  // torso front
  texture.putPixel({ x: 30, y: 30 }, BLUE); // different color

  tool.down(makeToolData(texture, { x: 20, y: 20 }));

  pixelIs(texture, 20, 20, GREEN, "clicked pixel replaced");
  pixelIs(texture, 1, 17, GREEN, "same color in unused region replaced");
  pixelIs(texture, 40, 4, GREEN, "same color on other part replaced");
  pixelIs(texture, 30, 30, BLUE, "different color untouched");
});

// --- Right-click erase state tests ---

test("right-click erases, left-click fills again after pointer up", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();

  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 2 }));
  pixelIs(texture, 10, 10, TRANSPARENT, "right-click erased the face");
  assert(config._values.bucketErase === false, "transient erase never written to config");

  tool.up();

  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 1 }));
  pixelIs(texture, 10, 10, GREEN, "left-click fills again after erase stroke ended");
});

test("switching tools mid-erase does not leave erase state behind", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace" });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();

  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 2 }));
  pixelIs(texture, 10, 10, TRANSPARENT, "right-click erased");

  // Tool switched away before any pointerup arrives.
  tool.onDeselect();

  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 1 }));
  pixelIs(texture, 10, 10, GREEN, "left-click fills after tool switch, no erase residue");
  assert(config._values.bucketErase === false, "config erase flag untouched");
});

test("manually enabled erase toggle is not overridden by right-click strokes", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace", bucketErase: true });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();

  // Right-click stroke while the manual toggle is on.
  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 2 }));
  pixelIs(texture, 10, 10, TRANSPARENT, "right-click erased");
  tool.up();

  assert(config._values.bucketErase === true, "manual erase toggle survives the stroke");

  // Manual toggle still in effect for left-click.
  tool.down(makeToolData(texture, { x: 12, y: 12 }, { button: 1 }));
  pixelIs(texture, 12, 12, TRANSPARENT, "left-click still erases while manual toggle is on");
});

test("manual erase toggle can be switched back off by the user", () => {
  const config = makeConfig({ fillStyle: "fill-face-replace", bucketErase: true });
  const tool = new BucketTool(config);
  const texture = headCubeTexture();

  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 2 }));
  tool.up();

  config.set("bucketErase", false);
  tool.down(makeToolData(texture, { x: 10, y: 10 }, { button: 1 }));
  pixelIs(texture, 10, 10, GREEN, "left-click fills after user disables the toggle");
});

console.log(failures === 0 ? "\nAll tests passed." : `\n${failures} assertion(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
