/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Minimal but pixel-accurate 2D canvas mock used by engine-level tests.
 *
 * Supports the subset of the CanvasRenderingContext2D API that CanvasEngine and
 * the painting tools rely on: save/restore, clearRect, fillRect, drawImage with
 * source rectangles, getImageData/putImageData, and marching-ants strokes.
 */

function parseColor(value) {
  if (typeof value !== 'string') return { r: 0, g: 0, b: 0, a: 255 };
  let hex = value.trim();
  if (hex.startsWith('#')) {
    hex = hex.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('');
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      return { r, g, b, a };
    }
  }
  const rgba = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/i.exec(value);
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] !== undefined ? Math.round(Number(rgba[4]) * 255) : 255,
    };
  }
  return { r: 0, g: 0, b: 0, a: 255 };
}

export function createMockCanvas(initialWidth = 0, initialHeight = 0) {
  const state = {
    width: 0,
    height: 0,
    pixels: new Uint8ClampedArray(0),
  };

  function allocate(width, height) {
    state.width = Math.max(0, Math.round(width));
    state.height = Math.max(0, Math.round(height));
    state.pixels = new Uint8ClampedArray(state.width * state.height * 4);
  }
  allocate(initialWidth, initialHeight);

  const ctx = {
    canvas: null,
    globalAlpha: 1.0,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDashOffset: 0,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    _stateStack: [],

    save() {
      this._stateStack.push({
        globalAlpha: this.globalAlpha,
        globalCompositeOperation: this.globalCompositeOperation,
        imageSmoothingEnabled: this.imageSmoothingEnabled,
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        lineCap: this.lineCap,
        lineJoin: this.lineJoin,
        lineDashOffset: this.lineDashOffset,
        font: this.font,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
      });
    },
    restore() {
      const prev = this._stateStack.pop();
      if (!prev) return;
      Object.assign(this, prev);
    },

    setLineDash() {},
    setTransform() {},
    resetTransform() {},

    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    arcTo() {},
    rect() {},
    clip() {},
    stroke() {},
    fill() {},
    fillText() {},
    strokeText() {},
    measureText(text) {
      return { width: String(text).length * 6 };
    },
    strokeRect() {},

    clearRect(x, y, w, h) {
      applyRect(state, x, y, w, h, (idx) => {
        state.pixels[idx] = 0;
        state.pixels[idx + 1] = 0;
        state.pixels[idx + 2] = 0;
        state.pixels[idx + 3] = 0;
      });
    },

    fillRect(x, y, w, h) {
      const color = parseColor(this.fillStyle);
      const alpha = (color.a / 255) * this.globalAlpha;
      applyRect(state, x, y, w, h, (idx) => {
        compositePixel(state, idx, color.r, color.g, color.b, alpha, this.globalCompositeOperation);
      });
    },

    drawImage(source, ...args) {
      if (!source) return;
      const srcState = source._state;
      if (!srcState) {
        // Non-canvas image source: nothing to rasterize in tests.
        return;
      }
      let sx = 0;
      let sy = 0;
      let sw = srcState.width;
      let sh = srcState.height;
      let dx = 0;
      let dy = 0;
      let dw = sw;
      let dh = sh;

      if (args.length === 2) {
        [dx, dy] = args;
        dw = sw;
        dh = sh;
      } else if (args.length === 4) {
        [dx, dy, dw, dh] = args;
      } else if (args.length === 8) {
        [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      } else {
        return;
      }

      if (dw === 0 || dh === 0 || sw === 0 || sh === 0) return;

      const scaleX = sw / dw;
      const scaleY = sh / dh;

      for (let oy = 0; oy < dh; oy++) {
        const destY = Math.round(dy + oy);
        if (destY < 0 || destY >= state.height) continue;
        for (let ox = 0; ox < dw; ox++) {
          const destX = Math.round(dx + ox);
          if (destX < 0 || destX >= state.width) continue;

          const srcX = Math.min(srcState.width - 1, Math.max(0, Math.floor(sx + ox * scaleX)));
          const srcY = Math.min(srcState.height - 1, Math.max(0, Math.floor(sy + oy * scaleY)));
          const sIdx = (srcY * srcState.width + srcX) * 4;
          const srcAlpha = (srcState.pixels[sIdx + 3] / 255) * this.globalAlpha;
          if (srcAlpha <= 0) continue;

          const dIdx = (destY * state.width + destX) * 4;
          compositePixel(
            state,
            dIdx,
            srcState.pixels[sIdx],
            srcState.pixels[sIdx + 1],
            srcState.pixels[sIdx + 2],
            srcAlpha,
            this.globalCompositeOperation
          );
        }
      }
    },

    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },

    getImageData(x, y, w, h) {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let oy = 0; oy < h; oy++) {
        for (let ox = 0; ox < w; ox++) {
          const srcX = Math.round(x + ox);
          const srcY = Math.round(y + oy);
          if (srcX < 0 || srcX >= state.width || srcY < 0 || srcY >= state.height) continue;
          const sIdx = (srcY * state.width + srcX) * 4;
          const dIdx = (oy * w + ox) * 4;
          out[dIdx] = state.pixels[sIdx];
          out[dIdx + 1] = state.pixels[sIdx + 1];
          out[dIdx + 2] = state.pixels[sIdx + 2];
          out[dIdx + 3] = state.pixels[sIdx + 3];
        }
      }
      return { width: w, height: h, data: out };
    },

    putImageData(imageData, dx = 0, dy = 0) {
      for (let oy = 0; oy < imageData.height; oy++) {
        for (let ox = 0; ox < imageData.width; ox++) {
          const destX = Math.round(dx + ox);
          const destY = Math.round(dy + oy);
          if (destX < 0 || destX >= state.width || destY < 0 || destY >= state.height) continue;
          const sIdx = (oy * imageData.width + ox) * 4;
          const dIdx = (destY * state.width + destX) * 4;
          state.pixels[dIdx] = imageData.data[sIdx];
          state.pixels[dIdx + 1] = imageData.data[sIdx + 1];
          state.pixels[dIdx + 2] = imageData.data[sIdx + 2];
          state.pixels[dIdx + 3] = imageData.data[sIdx + 3];
        }
      }
    },
  };

  const canvas = {
    tagName: 'CANVAS',
    style: {},
    className: '',
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() {
        return false;
      },
    },
    setAttribute() {},
    getAttribute() {
      return null;
    },
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: state.width, height: state.height };
    },
    getContext() {
      return ctx;
    },
    get width() {
      return state.width;
    },
    set width(value) {
      allocate(value, state.height || 1);
    },
    get height() {
      return state.height;
    },
    set height(value) {
      allocate(state.width || 1, value);
    },
    _state: state,
    _getPixel(x, y) {
      if (x < 0 || x >= state.width || y < 0 || y >= state.height) return null;
      const idx = (y * state.width + x) * 4;
      return [state.pixels[idx], state.pixels[idx + 1], state.pixels[idx + 2], state.pixels[idx + 3]];
    },
    _setPixel(x, y, r, g, b, a = 255) {
      if (x < 0 || x >= state.width || y < 0 || y >= state.height) return;
      const idx = (y * state.width + x) * 4;
      state.pixels[idx] = r;
      state.pixels[idx + 1] = g;
      state.pixels[idx + 2] = b;
      state.pixels[idx + 3] = a;
    },
    _fillAll(r, g, b, a = 255) {
      for (let i = 0; i < state.pixels.length; i += 4) {
        state.pixels[i] = r;
        state.pixels[i + 1] = g;
        state.pixels[i + 2] = b;
        state.pixels[i + 3] = a;
      }
    },
    _pixels: () => state.pixels,
  };

  ctx.canvas = canvas;
  return canvas;
}

function applyRect(state, x, y, w, h, fn) {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(state.width, Math.round(x + w));
  const y1 = Math.min(state.height, Math.round(y + h));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      fn((py * state.width + px) * 4);
    }
  }
}

function compositePixel(state, idx, r, g, b, srcAlpha, op) {
  const dstA = state.pixels[idx + 3] / 255;

  if (op === 'destination-out') {
    state.pixels[idx + 3] = Math.round(Math.max(0, dstA * (1 - srcAlpha)) * 255);
    return;
  }

  const outA = srcAlpha + dstA * (1 - srcA_safe(srcAlpha));
  if (outA <= 0) {
    state.pixels[idx] = 0;
    state.pixels[idx + 1] = 0;
    state.pixels[idx + 2] = 0;
    state.pixels[idx + 3] = 0;
    return;
  }

  state.pixels[idx] = Math.round((r * srcAlpha + state.pixels[idx] * dstA * (1 - srcAlpha)) / outA);
  state.pixels[idx + 1] = Math.round(
    (g * srcAlpha + state.pixels[idx + 1] * dstA * (1 - srcAlpha)) / outA
  );
  state.pixels[idx + 2] = Math.round(
    (b * srcAlpha + state.pixels[idx + 2] * dstA * (1 - srcAlpha)) / outA
  );
  state.pixels[idx + 3] = Math.round(outA * 255);
}

function srcA_safe(a) {
  return Math.min(1, Math.max(0, a));
}
