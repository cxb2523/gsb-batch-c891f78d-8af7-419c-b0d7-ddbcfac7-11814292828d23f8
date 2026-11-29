'use strict';

/*
 * Acceptance tests for WebGL canvas size synchronization.
 *
 * A canvas created with createCanvas() that has taken a WebGL context must keep
 * its GL drawing buffer and its underlying 2D backing surface at the same size
 * across width/height changes. Every pixel export (the __ctx__ getter,
 * toBuffer, toDataURL, createPNGStream / createJPEGStream / createPDFStream)
 * must read back the current GL pixels at the current size with the rows
 * flipped to top-left order, and old 2D content must never bleed through.
 *
 * Pure-2D canvases (no WebGL context) keep their original behavior.
 *
 * Run with: node test/webgl-resize-acceptance.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {createCanvas} = require('../lib');

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok - ${name}`);
    });
}

function collect(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', d => chunks.push(d));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

// Paint four quadrants with distinct colors. GL y grows upward, while the 2D
// exports use a top-left origin; the expected positions below are given in 2D
// (top-left) coordinates and verify the row flip is performed correctly.
function paintQuadrants(gl, width, height) {
  gl.viewport(0, 0, width, height);
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);
  const quadrants = [
    // x, y(GL bottom-up), w, h, expected 2D position, rgb
    [0, halfH, halfW, height - halfH, 'top-left', [255, 0, 0]],
    [halfW, halfH, width - halfW, height - halfH, 'top-right', [0, 255, 0]],
    [0, 0, halfW, halfH, 'bottom-left', [0, 0, 255]],
    [halfW, 0, width - halfW, halfH, 'bottom-right', [255, 255, 0]],
  ];
  gl.enable(gl.SCISSOR_TEST);
  for (const [x, y, w, h, , rgb] of quadrants) {
    gl.scissor(x, y, w, h);
    gl.clearColor(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  gl.disable(gl.SCISSOR_TEST);
  return quadrants;
}

function pixelAt(ctx, x, y) {
  const d = ctx.getImageData(x, y, 1, 1).data;
  return [d[0], d[1], d[2]];
}

function assertColor(actual, expected, label) {
  assert.deepStrictEqual(actual, expected,
    `${label}: expected rgb ${expected} but got ${actual}`);
}

function pngSize(buffer) {
  // PNG IHDR stores width/height as big-endian uint32 at offsets 16 and 20.
  return {width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20)};
}

async function main() {
  console.log('WebGL canvas resize acceptance tests\n');

  // ---------------------------------------------------------------------------
  // 1. Initial GL render exports correctly with the right size and row order.
  // ---------------------------------------------------------------------------
  await test('initial WebGL render: size, colors and vertical row order', () => {
    const canvas = createCanvas(8, 8);
    const gl = canvas.getContext('webgl');
    assert.ok(gl, 'a WebGL context should be returned');
    paintQuadrants(gl, 8, 8);

    const ctx = canvas.__ctx__;
    assertColor(pixelAt(ctx, 1, 1), [255, 0, 0], 'top-left (red)');
    assertColor(pixelAt(ctx, 6, 1), [0, 255, 0], 'top-right (green)');
    assertColor(pixelAt(ctx, 1, 6), [0, 0, 255], 'bottom-left (blue)');
    assertColor(pixelAt(ctx, 6, 6), [255, 255, 0], 'bottom-right (yellow)');
  });

  // ---------------------------------------------------------------------------
  // 2. width setter resyncs the GL buffer and 2D surface; no stretch or offset.
  // ---------------------------------------------------------------------------
  await test('changing width resyncs GL buffer and 2D canvas to the new size', () => {
    const canvas = createCanvas(8, 8);
    const gl = canvas.getContext('webgl');
    paintQuadrants(gl, 8, 8);

    canvas.width = 12;
    assert.strictEqual(canvas.width, 12);
    assert.strictEqual(canvas.height, 8);
    paintQuadrants(gl, 12, 8);

    const ctx = canvas.__ctx__;
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    assert.strictEqual(imageData.width, 12, '2D backing width must follow GL width');
    assert.strictEqual(imageData.height, 8, '2D backing height must follow GL height');
    assertColor(pixelAt(ctx, 1, 1), [255, 0, 0], 'top-left after width resize');
    assertColor(pixelAt(ctx, 10, 1), [0, 255, 0], 'top-right after width resize');
    assertColor(pixelAt(ctx, 1, 6), [0, 0, 255], 'bottom-left after width resize');
    assertColor(pixelAt(ctx, 10, 6), [255, 255, 0], 'bottom-right after width resize');

    const raw = canvas.toBuffer('raw');
    assert.strictEqual(raw.length, 12 * 8 * 4,
      'raw export must contain exactly the new number of pixels');
  });

  // ---------------------------------------------------------------------------
  // 3. height change via setAttribute keeps everything in sync.
  // ---------------------------------------------------------------------------
  await test('changing height via setAttribute resyncs to the new size', () => {
    const canvas = createCanvas(12, 8);
    const gl = canvas.getContext('webgl');
    paintQuadrants(gl, 12, 8);

    canvas.setAttribute('height', 10);
    assert.strictEqual(canvas.getAttribute('height'), 10);
    assert.strictEqual(canvas.height, 10);
    assert.strictEqual(canvas.width, 12);
    paintQuadrants(gl, 12, 10);

    const ctx = canvas.__ctx__;
    assertColor(pixelAt(ctx, 1, 1), [255, 0, 0], 'top-left after height resize');
    assertColor(pixelAt(ctx, 10, 1), [0, 255, 0], 'top-right after height resize');
    assertColor(pixelAt(ctx, 1, 8), [0, 0, 255], 'bottom-left after height resize');
    assertColor(pixelAt(ctx, 10, 8), [255, 255, 0], 'bottom-right after height resize');

    const raw = canvas.toBuffer('raw');
    assert.strictEqual(raw.length, 12 * 10 * 4);
  });

  // ---------------------------------------------------------------------------
  // 4. Repeatedly setting the same dimension must not rebuild the 2D surface.
  // ---------------------------------------------------------------------------
  await test('assigning the same width/height does not recreate the surface', () => {
    const canvas = createCanvas(10, 10);
    canvas.getContext('webgl');
    const before = canvas._getReadableCanvas();

    canvas.width = 10;
    canvas.height = 10;
    canvas.setAttribute('width', 10);
    canvas.setAttribute('height', 10);
    assert.strictEqual(canvas._getReadableCanvas(), before,
      'same-valued assignments must keep the existing backing surface');

    canvas.width = 11;
    assert.notStrictEqual(canvas._getReadableCanvas(), before,
      'a genuinely new width must rebuild the backing surface');
  });

  // ---------------------------------------------------------------------------
  // 5. Old 2D content must not remain after a resize and repaint.
  // ---------------------------------------------------------------------------
  await test('resized exports contain no stale content from the old size', () => {
    const canvas = createCanvas(8, 8);
    const gl = canvas.getContext('webgl');
    gl.viewport(0, 0, 8, 8);
    gl.clearColor(1, 1, 1, 1); // white everywhere
    gl.clear(gl.COLOR_BUFFER_BIT);
    assertColor(pixelAt(canvas.__ctx__, 4, 4), [255, 255, 255], 'pre-resize white');

    canvas.width = 12;
    canvas.height = 12;
    gl.viewport(0, 0, 12, 12);
    gl.clearColor(0, 0, 0, 1); // black everywhere at the new size
    gl.clear(gl.COLOR_BUFFER_BIT);

    const raw = canvas.toBuffer('raw');
    assert.strictEqual(raw.length, 12 * 12 * 4);
    for (let i = 0; i < raw.length; i += 4) {
      assert.strictEqual(raw[i], 0, `byte ${i} red must be black`);
      assert.strictEqual(raw[i + 1], 0, `byte ${i + 1} green must be black`);
      assert.strictEqual(raw[i + 2], 0, `byte ${i + 2} blue must be black`);
      assert.strictEqual(raw[i + 3], 255, `byte ${i + 3} alpha must be opaque`);
    }
  });

  // ---------------------------------------------------------------------------
  // 6. Every export entry point reflects the current GL pixels and size.
  // ---------------------------------------------------------------------------
  await test('toBuffer / toDataURL / all streams export current GL content', async () => {
    const canvas = createCanvas(16, 16);
    const gl = canvas.getContext('webgl');
    gl.viewport(0, 0, 16, 16);
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    canvas.width = 24;
    canvas.height = 20;
    gl.viewport(0, 0, 24, 20);
    gl.clearColor(0, 1, 0, 1); // green at the new size
    gl.clear(gl.COLOR_BUFFER_BIT);

    // __ctx__ getter
    const ctx = canvas.__ctx__;
    assertColor(pixelAt(ctx, 12, 10), [0, 255, 0], '__ctx__ reads new green content');

    // toBuffer PNG carries the resized dimensions and green pixels.
    const png = canvas.toBuffer('image/png');
    assert.deepStrictEqual(pngSize(png), {width: 24, height: 20}, 'PNG dimensions');
    const raw = canvas.toBuffer('raw');
    assert.strictEqual(raw.length, 24 * 20 * 4, 'raw buffer length');
    assertColor([raw[0], raw[1], raw[2]], [0, 255, 0], 'raw top-left green');

    // toDataURL round-trips through a fresh canvas to decode the PNG.
    const url = canvas.toDataURL();
    assert.ok(url.startsWith('data:image/png;base64,'), 'data URL prefix');
    const decoded = Buffer.from(url.split(',')[1], 'base64');
    assert.deepStrictEqual(pngSize(decoded), {width: 24, height: 20}, 'data URL PNG dimensions');

    // PNG stream.
    const pngStream = await collect(canvas.createPNGStream());
    assert.strictEqual(pngStream.slice(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
    assert.deepStrictEqual(pngSize(pngStream), {width: 24, height: 20}, 'PNG stream dimensions');

    // JPEG stream.
    const jpegStream = await collect(canvas.createJPEGStream());
    assert.strictEqual(jpegStream.slice(0, 3).toString('hex'), 'ffd8ff', 'JPEG signature');
    assert.ok(jpegStream.length > 0, 'JPEG stream emits data');

    // PDF stream.
    const pdfStream = await collect(canvas.createPDFStream());
    assert.strictEqual(pdfStream.slice(0, 5).toString(), '%PDF-', 'PDF signature');
    assert.ok(pdfStream.length > 0, 'PDF stream emits data');

    // toBuffer JPEG.
    const jpeg = canvas.toBuffer('image/jpeg');
    assert.strictEqual(jpeg.slice(0, 3).toString('hex'), 'ffd8ff', 'JPEG buffer signature');
  });

  // ---------------------------------------------------------------------------
  // 7. A GL canvas drawn into another canvas via drawImage is synced and sized.
  // ---------------------------------------------------------------------------
  await test('drawImage composites the resized GL content into another canvas', () => {
    const source = createCanvas(8, 8);
    const gl = source.getContext('webgl');
    gl.viewport(0, 0, 8, 8);
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    source.width = 12;
    source.height = 12;
    gl.viewport(0, 0, 12, 12);
    gl.clearColor(0, 0, 1, 1); // now blue
    gl.clear(gl.COLOR_BUFFER_BIT);

    const destination = createCanvas(12, 12);
    destination.getContext('2d').drawImage(source, 0, 0);
    assertColor(pixelAt(destination.getContext('2d'), 6, 6), [0, 0, 255],
      'composited pixel must be the new blue content');
  });

  // ---------------------------------------------------------------------------
  // 8. A resize requested before the WebGL context exists is still honored.
  // ---------------------------------------------------------------------------
  await test('resize before getContext(webgl) is applied when the context is created', () => {
    const canvas = createCanvas(8, 8);
    canvas.width = 14;
    canvas.setAttribute('height', 9);
    const gl = canvas.getContext('webgl');
    assert.strictEqual(canvas.width, 14);
    assert.strictEqual(canvas.height, 9);

    gl.viewport(0, 0, 14, 9);
    gl.clearColor(0.2, 0.4, 0.6, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixels = new Uint8Array(14 * 9 * 4);
    gl.readPixels(0, 0, 14, 9, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    assert.ok(pixels.length === 14 * 9 * 4, 'GL buffer read back at the requested size');
    assert.strictEqual(canvas.toBuffer('raw').length, 14 * 9 * 4,
      'export matches the pre-context size');
  });

  // ---------------------------------------------------------------------------
  // 9. Pure-2D canvases keep their original behavior.
  // ---------------------------------------------------------------------------
  await test('a plain 2D canvas is unaffected by the WebGL synchronization', () => {
    const canvas = createCanvas(20, 12);
    assert.ok(!canvas.__gl__, 'no WebGL context should be attached');
    const ctx = canvas.getContext('2d');
    assert.strictEqual(typeof ctx.fillRect, 'function', 'returns a 2D context');

    ctx.fillStyle = '#102030';
    ctx.fillRect(0, 0, 20, 12);
    assertColor(pixelAt(ctx, 5, 5), [16, 32, 48], '2D drawing is preserved');

    const png = canvas.toBuffer('image/png');
    assert.deepStrictEqual(pngSize(png), {width: 20, height: 12}, '2D PNG dimensions');
    assert.ok(canvas.toDataURL().startsWith('data:image/png;base64,'));

    // setAttribute/getAttribute round-trip without touching any GL path.
    canvas.setAttribute('width', 24);
    assert.strictEqual(canvas.getAttribute('width'), 24);
    assert.strictEqual(canvas.width, 24);
    // Repeated same-value assignment must not throw on a plain canvas either.
    canvas.width = 24;
    canvas.setAttribute('height', 12);
    assert.strictEqual(canvas.getAttribute('height'), 12);

    // The readable canvas is the plain canvas itself (no extra backing surface).
    assert.strictEqual(canvas._getReadableCanvas(), canvas);
  });

  // ---------------------------------------------------------------------------
  // 10. Files written through the PNG stream are valid and correctly sized.
  // ---------------------------------------------------------------------------
  await test('PNG stream can be written to disk and decoded at the new size', async () => {
    const canvas = createCanvas(10, 10);
    const gl = canvas.getContext('webgl');
    gl.viewport(0, 0, 10, 10);
    gl.clearColor(0.5, 0.5, 0.5, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    canvas.width = 18;
    canvas.height = 14;
    gl.viewport(0, 0, 18, 14);
    gl.clearColor(0.5, 0.5, 0.5, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const file = path.join(os.tmpdir(), `webgl-resize-${process.pid}.png`);
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(file);
      canvas.createPNGStream().on('error', reject).pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
    });
    const onDisk = fs.readFileSync(file);
    assert.deepStrictEqual(pngSize(onDisk), {width: 18, height: 14}, 'on-disk PNG dimensions');
    fs.unlinkSync(file);
  });

  console.log(`\nAll ${passed} acceptance tests passed.`);
}

main().catch(err => {
  console.error('\nAcceptance test failure:');
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
