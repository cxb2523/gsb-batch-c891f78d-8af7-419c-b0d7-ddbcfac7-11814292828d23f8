import { assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import { environmentErrorCategory } from "../../src/js/error.ts";
import type { GlyphAtlasTexture, RenderBackend } from "../../src/js/renderer/backend.ts";
import { GlyphAtlas, loadFont, TextMetrics } from "../../src/js/renderer/text.ts";

Deno.test("cursor indices use 1-based UTF-8 offsets at text boundaries", () => {
  withTextMetrics((metrics) => {
    assertEquals(metrics.measureCursorIndex(10, 0, "", -1, 0), 1);
    assertEquals(metrics.measureCursorIndex(10, 0, "aaa", -1, 0), 1);
    assertEquals(metrics.measureCursorIndex(10, 0, "aaa", 0, 0), 1);
    assertEquals(metrics.measureCursorIndex(10, 0, "aaa", 0.5, 0), 2);
    assertEquals(metrics.measureCursorIndex(10, 0, "aaa", 100, 0), 4);
  });
});

Deno.test("cursor indices include preceding lines and newlines", () => {
  withTextMetrics((metrics) => {
    assertEquals(metrics.measureCursorIndex(10, 0, "ab\ncde", 0, 10), 4);
    assertEquals(metrics.measureCursorIndex(10, 0, "ab\ncde", 2, 10), 6);
  });
});

Deno.test("cursor indices follow Unicode scalar boundaries and UTF-8 byte lengths", () => {
  withTextMetrics((metrics) => {
    assertEquals(metrics.measureCursorIndex(10, 0, "aé😀b", 1.5, 0), 4);
    assertEquals(metrics.measureCursorIndex(10, 0, "aé😀b", 2.5, 0), 8);
    assertEquals(metrics.measureCursorIndex(10, 0, "aé😀b", 100, 0), 9);
  });
});

Deno.test("cursor indices treat color escapes as zero-width atomic tokens", () => {
  withTextMetrics((metrics) => {
    assertEquals(metrics.measureCursorIndex(10, 0, "^7a^x12AbCDef", 0, 0), 1);
    assertEquals(metrics.measureCursorIndex(10, 0, "^7a^x12AbCDef", 0.5, 0), 4);
    assertEquals(metrics.measureCursorIndex(10, 0, "^7a^x12AbCDef", 1.5, 0), 13);
    assertEquals(metrics.measureCursorIndex(10, 0, "^7a^x12AbCDef", 100, 0), 14);
  });
});

function withTextMetrics(run: (metrics: TextMetrics) => void) {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(_width: number, _height: number) {}

    getContext() {
      return {
        font: "",
        measureText: (text: string) => ({ width: [...text].length }),
      };
    }
  } as unknown as typeof OffscreenCanvas;

  try {
    run(new TextMetrics());
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
}

Deno.test("font parsing failures are classified as initial asset errors", async () => {
  const parsingError = new Error("invalid font data");
  const originalFetch = globalThis.fetch;
  const originalFontFace = globalThis.FontFace;
  const originalSelf = globalThis.self;

  globalThis.fetch = async () => new Response(new ArrayBuffer(8));
  globalThis.FontFace = class {
    load() {
      return Promise.reject(parsingError);
    }
  } as unknown as typeof FontFace;
  globalThis.self = { fonts: { add: () => {} } } as unknown as typeof self;
  try {
    const error = await assertRejects(() => loadFont("/broken.woff", "Broken"));
    assertInstanceOf(error, Error);
    assertEquals(error.message, parsingError.message);
    assertEquals(error.stack, parsingError.stack);
    assertEquals(error.cause, parsingError);
    assertEquals(environmentErrorCategory(error), "assetLoad");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.FontFace = originalFontFace;
    globalThis.self = originalSelf;
  }
});

Deno.test("glyph page eviction flushes resolved glyphs before reusing an atlas layer", () => {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    width: number;
    height: number;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }

    getContext() {
      return {
        font: "",
        fillStyle: "",
        textBaseline: "",
        fillText: () => {},
        getImageData: () => {
          const data = new Uint8ClampedArray(this.width * this.height * 4);
          data[3] = 255;
          return { data };
        },
      };
    }
  } as unknown as typeof OffscreenCanvas;

  const events: string[] = [];
  const active = new Set<string>();
  const backend = {
    createGlyphAtlasTexture: (id: string, width: number, height: number, layers: number) => {
      events.push("create");
      active.add(id);
      return { id, width, height, layers, layer: 0 };
    },
    uploadGlyph: () => events.push("upload"),
    drawQuad: (...args: unknown[]) => {
      const texture = args[16] as { id: string };
      if (!active.has(texture.id)) throw new Error("draw used a destroyed glyph texture");
      events.push("draw");
    },
    flush: () => events.push("flush"),
    destroyGlyphAtlasTexture: (texture: { id: string }) => {
      events.push("destroy");
      active.delete(texture.id);
    },
  } as unknown as RenderBackend;
  const textMetrics = {
    measureGlyph: () => ({
      width: 1,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 1,
      actualBoundingBoxAscent: 1,
      actualBoundingBoxDescent: 0,
    }),
  } as unknown as TextMetrics;

  try {
    const atlas = new GlyphAtlas(textMetrics, { atlasSize: 3, maxPages: 1 });
    atlas.setBackend(backend);
    atlas.draw(12, 0, "ab", 0, 0, 0xffffffff);
    assertEquals(events, ["create", "upload", "draw", "flush", "upload", "draw"]);
    assertEquals(atlas.getStats().evictions, 1);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

Deno.test("glyph cache hits update the LRU age of their atlas layer", () => {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    width: number;
    height: number;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }

    getContext() {
      return {
        font: "",
        fillStyle: "",
        textBaseline: "",
        fillText: () => {},
        getImageData: () => {
          const data = new Uint8ClampedArray(this.width * this.height * 4);
          data[3] = 255;
          return { data };
        },
      };
    }
  } as unknown as typeof OffscreenCanvas;

  const uploadedLayers: number[] = [];
  const backend = {
    createGlyphAtlasTexture: (id: string, width: number, height: number, layers: number) => ({
      id,
      width,
      height,
      layers,
      layer: 0,
    }),
    uploadGlyph: (texture: { layer: number }) => uploadedLayers.push(texture.layer),
    drawQuad: () => {},
    flush: () => {},
  } as unknown as RenderBackend;
  const textMetrics = {
    measureGlyph: () => ({
      width: 1,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 1,
      actualBoundingBoxAscent: 1,
      actualBoundingBoxDescent: 0,
    }),
  } as unknown as TextMetrics;

  try {
    const atlas = new GlyphAtlas(textMetrics, { atlasSize: 3, maxPages: 2 });
    atlas.setBackend(backend);
    atlas.draw(12, 0, "abbcb", 0, 0, 0xffffffff);
    assertEquals(uploadedLayers, [0, 1, 0]);
    assertEquals(atlas.getStats().misses, 3);
    assertEquals(atlas.getStats().evictions, 1);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

Deno.test("glyph rasterization preserves the line box bottom baseline", () => {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  let baseline = "";
  let fillPosition: [number, number] | undefined;
  globalThis.OffscreenCanvas = class {
    width: number;
    height: number;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }

    getContext() {
      return {
        font: "",
        fillStyle: "",
        get textBaseline() {
          return baseline;
        },
        set textBaseline(value: string) {
          baseline = value;
        },
        fillText: (_text: string, x: number, y: number) => {
          fillPosition = [x, y];
        },
        getImageData: () => {
          const data = new Uint8ClampedArray(this.width * this.height * 4);
          data[(6 * this.width + 2) * 4 + 3] = 255;
          return { data };
        },
      };
    }
  } as unknown as typeof OffscreenCanvas;

  let coords: number[] | undefined;
  let uploaded: Uint8Array | undefined;
  const backend = {
    createGlyphAtlasTexture: (id: string, width: number, height: number, layers: number) => ({
      id,
      width,
      height,
      layers,
      layer: 0,
    }),
    uploadGlyph: (
      _texture: unknown,
      _x: number,
      _y: number,
      _width: number,
      _height: number,
      pixels: Uint8Array,
    ) => uploaded = pixels,
    drawQuad: (...args: unknown[]) => coords = args.slice(0, 8) as number[],
  } as unknown as RenderBackend;
  const textMetrics = {
    measureGlyph: () => ({
      width: 3,
      actualBoundingBoxLeft: 1,
      actualBoundingBoxRight: 2,
      actualBoundingBoxAscent: 4,
      actualBoundingBoxDescent: 2,
    }),
  } as unknown as TextMetrics;

  try {
    const atlas = new GlyphAtlas(textMetrics);
    atlas.setBackend(backend);
    atlas.draw(10, 0, "g", 4, 8, 0xffffffff);
    assertEquals(baseline, "bottom");
    assertEquals(fillPosition, [1, 10]);
    assertEquals(coords, [4, 13, 7, 13, 7, 16, 4, 16]);
    assertEquals(uploaded, new Uint8Array([0, 0, 0, 0, 255, 0, 0, 0, 0]));
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

function mockGlyphOffscreenCanvas() {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    width: number;
    height: number;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }

    getContext() {
      return {
        font: "",
        fillStyle: "",
        textBaseline: "",
        fillText: () => {},
        getImageData: () => {
          const data = new Uint8ClampedArray(this.width * this.height * 4);
          data[3] = 255;
          return { data };
        },
      };
    }
  } as unknown as typeof OffscreenCanvas;
  return originalOffscreenCanvas;
}

function singleGlyphTextMetrics(): TextMetrics {
  return {
    measureGlyph: () => ({
      width: 1,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 1,
      actualBoundingBoxAscent: 1,
      actualBoundingBoxDescent: 0,
    }),
  } as unknown as TextMetrics;
}

type GlyphBackendSpies = {
  backend: RenderBackend;
  events: string[];
  createdTextures: GlyphAtlasTexture[];
  destroyedTextures: GlyphAtlasTexture[];
  uploadedLayers: number[];
  drawLayers: number[];
};

function recordingGlyphBackend(): GlyphBackendSpies {
  const events: string[] = [];
  const createdTextures: GlyphAtlasTexture[] = [];
  const destroyedTextures: GlyphAtlasTexture[] = [];
  const uploadedLayers: number[] = [];
  const drawLayers: number[] = [];
  const backend = {
    createGlyphAtlasTexture: (id: string, width: number, height: number, layers: number) => {
      events.push("create");
      const texture = { id, width, height, layers, layer: 0 };
      createdTextures.push(texture);
      return texture;
    },
    uploadGlyph: (texture: GlyphAtlasTexture) => {
      events.push("upload");
      uploadedLayers.push(texture.layer);
    },
    drawQuad: (...args: unknown[]) => {
      events.push("draw");
      drawLayers.push(args[18] as number);
    },
    flush: () => events.push("flush"),
    destroyGlyphAtlasTexture: (texture: GlyphAtlasTexture) => {
      events.push("destroy");
      destroyedTextures.push(texture);
    },
  } as unknown as RenderBackend;
  return { backend, events, createdTextures, destroyedTextures, uploadedLayers, drawLayers };
}

Deno.test("evicted glyphs are re-rasterized and re-uploaded once the page fills again", () => {
  const originalOffscreenCanvas = mockGlyphOffscreenCanvas();
  const spies = recordingGlyphBackend();
  const textMetrics = singleGlyphTextMetrics();

  try {
    // A 3x3 atlas page only fits one padded glyph; the second scalar evicts it.
    const atlas = new GlyphAtlas(textMetrics, { atlasSize: 3, maxPages: 1 });
    atlas.setBackend(spies.backend);

    atlas.draw(12, 0, "ab", 0, 0, 0xffffffff);
    assertEquals(spies.events, ["create", "upload", "draw", "flush", "upload", "draw"]);
    assertEquals(spies.createdTextures.length, 1);
    assertEquals(atlas.getStats().evictions, 1);
    assertEquals(atlas.getStats().pages, 1);
    // The replacement page reuses the same layer, so page index and layer stay aligned.
    assertEquals(spies.uploadedLayers, [0, 0]);
    assertEquals(spies.drawLayers, [0, 0]);

    // Redrawing the evicted first scalar must miss the cache and rasterize/upload it again.
    atlas.resetFrameStats();
    atlas.draw(12, 0, "a", 0, 0, 0xffffffff);
    assertEquals(atlas.getStats().misses, 1);
    assertEquals(atlas.getStats().hits, 0);
    assertEquals(atlas.getStats().evictions, 1);
    assertEquals(spies.events.slice(-2), ["upload", "draw"]);
    assertEquals(spies.createdTextures.length, 1);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

Deno.test("setBackend destroys the old atlas texture and lazily creates the new one", () => {
  const originalOffscreenCanvas = mockGlyphOffscreenCanvas();
  const oldSpies = recordingGlyphBackend();
  const newSpies = recordingGlyphBackend();
  const textMetrics = singleGlyphTextMetrics();

  try {
    const atlas = new GlyphAtlas(textMetrics, { atlasSize: 3, maxPages: 2 });
    atlas.setBackend(oldSpies.backend);

    // The texture is not created at setBackend time, only on the first glyph upload.
    assertEquals(oldSpies.createdTextures.length, 0);
    atlas.draw(12, 0, "a", 0, 0, 0xffffffff);
    assertEquals(oldSpies.createdTextures.length, 1);
    const oldTexture = oldSpies.createdTextures[0];

    // Switching backends flushes queued batches before destroying the old texture,
    // and the new backend owns no atlas texture until its first draw.
    atlas.setBackend(newSpies.backend);
    assertEquals(oldSpies.events.slice(-2), ["flush", "destroy"]);
    assertEquals(oldSpies.destroyedTextures, [oldTexture]);
    assertEquals(newSpies.createdTextures.length, 0);
    assertEquals(atlas.getStats().pages, 0);

    // Glyph caches were cleared, so the first draw on the new backend misses and uploads.
    atlas.resetFrameStats();
    atlas.draw(12, 0, "a", 0, 0, 0xffffffff);
    assertEquals(newSpies.createdTextures.length, 1);
    assertEquals(newSpies.destroyedTextures, []);
    assertEquals(atlas.getStats().misses, 1);
    assertEquals(newSpies.uploadedLayers, [0]);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});

Deno.test("drawing without a backend is a safe no-op", () => {
  const originalOffscreenCanvas = mockGlyphOffscreenCanvas();
  const spies = recordingGlyphBackend();
  const textMetrics = singleGlyphTextMetrics();

  try {
    const atlas = new GlyphAtlas(textMetrics, { atlasSize: 3, maxPages: 1 });

    // No backend configured yet: drawing must be skipped rather than throw.
    const before = atlas.getStats();
    atlas.draw(12, 0, "abc", 0, 0, 0xffffffff);
    assertEquals(atlas.getStats(), before);

    // Switching from a configured backend to undefined flushes and tears the texture down.
    atlas.setBackend(spies.backend);
    atlas.draw(12, 0, "a", 0, 0, 0xffffffff);
    atlas.setBackend(undefined);
    assertEquals(spies.events.slice(-2), ["flush", "destroy"]);
    assertEquals(atlas.getStats().pages, 0);

    const afterTeardown = atlas.getStats();
    atlas.draw(12, 0, "abc", 0, 0, 0xffffffff);
    assertEquals(atlas.getStats(), afterTeardown);
  } finally {
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
  }
});
