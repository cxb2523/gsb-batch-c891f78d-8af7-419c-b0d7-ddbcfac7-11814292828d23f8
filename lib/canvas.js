const {Canvas, Image} = require('canvas');
const EventEmitter = require('events');
const createGLContext = require('gl');

const _ctx = Symbol('ctx');
const _surface = Symbol('surface');
const _width = Symbol('width');
const _height = Symbol('height');

function putImageData(gl, canvas) {
  // Always read back at the *current* logical size so the exported image can
  // never lag behind a resize of the GL drawing buffer.
  const width = canvas[_width];
  const height = canvas[_height];
  const ctx = canvas[_ctx];

  const data = ctx.getImageData(0, 0, width, height);

  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

  // GL origin is bottom-left; flip the rows into top-left order for the 2D
  // canvas so exported pixels are not vertically mirrored.
  for(let i = 0; i < height; i++) {
    for(let j = 0; j < width; j++) {
      const col = j;
      const row = height - i - 1;
      for(let k = 0; k < 4; k++) {
        const idx = 4 * (row * width + col) + k;
        const idx2 = 4 * (i * width + col) + k;
        data.data[idx] = pixels[idx2];
      }
    }
  }

  ctx.putImageData(data, 0, 0);
  return ctx;
}

class NodeCanvasElement extends Canvas {
  constructor(...args) {
    super(...args);
    this.__event__ = new EventEmitter();
    this.__attributes__ = {};
    this.style = {};
    // Track the logical dimensions ourselves. A dedicated 2D backing surface
    // (rebuilt on every real size change) guarantees the GL drawing buffer and
    // the pixels used for 2D export always share one size, even on runtimes
    // where the native canvas width/height setters cannot resize in place.
    this[_width] = super.width;
    this[_height] = super.height;
  }

  get width() {
    return this.__gl__ ? this[_width] : super.width;
  }

  set width(value) {
    // Always remember the requested logical size, so a resize that happens
    // before the WebGL context exists is still honored when it is created.
    const previous = this[_width];
    this[_width] = value;
    if(this.__gl__) {
      // Repeatedly assigning the same value must not rebuild anything.
      if(previous === value) return;
      const ext = this.__gl__.getExtension('STACKGL_resize_drawingbuffer');
      ext.resize(value, this[_height]);
      this._recreateSurface();
    } else {
      super.width = value;
    }
  }

  get height() {
    return this.__gl__ ? this[_height] : super.height;
  }

  set height(value) {
    const previous = this[_height];
    this[_height] = value;
    if(this.__gl__) {
      if(previous === value) return;
      const ext = this.__gl__.getExtension('STACKGL_resize_drawingbuffer');
      ext.resize(this[_width], value);
      this._recreateSurface();
    } else {
      super.height = value;
    }
  }

  get clientWidth() {
    return this.width;
  }

  get clientHeight() {
    return this.height;
  }

  get __ctx__() {
    const gl = this.__gl__;
    if(gl) {
      putImageData(gl, this);
    }
    return this[_ctx];
  }

  // Build a fresh, correctly sized 2D backing canvas. A brand-new surface is
  // blank, so content drawn at an old size can never bleed into exports after
  // a resize. The WebGL context keeps an internal reference to this surface so
  // headless-gl's process-exit cleanup always sees a canvas whose size matches
  // the GL drawing buffer.
  _recreateSurface() {
    const surface = new Canvas(this[_width], this[_height]);
    this[_surface] = surface;
    this[_ctx] = surface.getContext('2d');
    if(this.__gl__) {
      this.__gl__[_surface] = surface;
    }
    return surface;
  }

  // The canvas whose pixels actually back 2D drawing / exports. Used by the
  // drawImage hook in lib/index.js so other canvases render the synced image.
  _getReadableCanvas() {
    return this.__gl__ ? this[_surface] : this;
  }

  getContext(type, options) {
    if(this.__contextType__ && this.__contextType__ !== type) return null;
    if(this.__gl__) return this.__gl__;
    this.__contextType__ = type;
    if(type === 'webgl' || type === 'webgl2') {
      const {width, height} = this;
      // Keep the inherited canvas at the requested size before the GL context
      // is created, so a resize performed before getContext() is not lost.
      if(super.width !== width) super.width = width;
      if(super.height !== height) super.height = height;
      // Dedicated 2D backing surface that always matches the GL dimensions.
      this._recreateSurface();
      const ctx = createGLContext(width, height, options);
      const _getUniformLocation = ctx.getUniformLocation;

      // Temporary fix https://github.com/stackgl/headless-gl/issues/170
      ctx.getUniformLocation = function (program, name) {
        if(program._uniforms && !/\[\d+\]$/.test(name)) {
          const reg = new RegExp(`${name}\\[\\d+\\]$`);
          for(let i = 0; i < program._uniforms.length; i++) {
            const _name = program._uniforms[i].name;
            if(reg.test(_name)) {
              name = _name;
            }
          }
        }
        return _getUniformLocation.call(this, program, name);
      };

      // Publicly, gl.canvas is the logical canvas element (its width/height
      // always report the current size, matching browser behavior). The sized
      // 2D backing surface is held on a non-enumerable internal property so
      // native cleanup never touches the wrapper's (possibly stale) surface.
      Object.defineProperty(ctx, 'canvas', {
        enumerable: true,
        get: () => this,
      });
      const _tetImage2D = ctx.texImage2D;
      ctx.texImage2D = function (...args) {
        let pixels = args[args.length - 1];
        if(pixels && pixels._image) pixels = pixels._image;
        if(pixels instanceof Image) {
          const canvas = new Canvas(pixels.width, pixels.height);
          canvas.getContext('2d').drawImage(pixels, 0, 0);
          args[args.length - 1] = canvas;
        }
        return _tetImage2D.apply(this, args);
      };
      this.__gl__ = ctx;
      // Keep the GL context's internal backing-surface reference current from
      // creation time (the earlier _recreateSurface() predated this.__gl__).
      ctx[_surface] = this[_surface];
      return this.__gl__;
    }
    return super.getContext(type, options);
  }

  toBuffer(...args) {
    const gl = this.__gl__;
    if(gl) {
      putImageData(gl, this);
      return this[_surface].toBuffer(...args);
    }
    return super.toBuffer(...args);
  }

  toDataURL(...args) {
    const gl = this.__gl__;
    if(gl) {
      putImageData(gl, this);
      return this[_surface].toDataURL(...args);
    }
    return super.toDataURL(...args);
  }

  createPNGStream(...args) {
    const gl = this.__gl__;
    if(gl) {
      putImageData(gl, this);
      return this[_surface].createPNGStream(...args);
    }
    return super.createPNGStream(...args);
  }

  createJPEGStream(...args) {
    const gl = this.__gl__;
    if(gl) {
      putImageData(gl, this);
      return this[_surface].createJPEGStream(...args);
    }
    return super.createJPEGStream(...args);
  }

  createPDFStream(...args) {
    const gl = this.__gl__;
    if(gl) {
      putImageData(gl, this);
      // node-canvas can only stream PDF from a PDF-typed surface. Copy the
      // synced GL pixels through an independent intermediate canvas: using the
      // shared backing surface directly as a drawImage source leaves a dangling
      // cairo snapshot on it that aborts the next pixel readback.
      const snapshot = new Canvas(this[_width], this[_height]);
      snapshot.getContext('2d').drawImage(this[_surface], 0, 0);
      const pdfCanvas = new Canvas(this[_width], this[_height], 'pdf');
      pdfCanvas.getContext('2d').drawImage(snapshot, 0, 0);
      return pdfCanvas.createPDFStream(...args);
    }
    return super.createPDFStream(...args);
  }

  addEventListener(type, listener) {
    return this.__event__.addListener(type, listener);
  }

  removeEventListener(type, listener) {
    if(listener) {
      return this.__event__.removeListener(type, listener);
    }
    return this.removeAllListeners(type);
  }

  dispatchEvent(event) {
    event.target = this;
    return this.emit(event.type, event);
  }

  setAttribute(key, value) {
    this.__attributes__[key] = value;

    if(key === 'width') {
      this.width = value;
    }

    if(key === 'height') {
      this.height = value;
    }
  }

  getAttribute(key) {
    if(key === 'width') {
      return this.width;
    }
    if(key === 'height') {
      return this.height;
    }
    return this.__attributes__[key];
  }

  removeAttribute(key) {
    delete this.__attributes__[key];
  }
}

module.exports = NodeCanvasElement;
