import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlyphAtlas } from '../../rendering/webgl/glyph-atlas';
import {
    createGlyphContext, createWebGLContext, createWebGLFixture, renderRegion, webglOptions
} from './helpers/webgl-fixture';
import { WebGLRenderer } from '../../rendering/renderer';

afterEach(() => vi.restoreAllMocks());

function createAtlas(maxTextureSize = 1024) {
    const { gl, loseContext } = createWebGLContext(maxTextureSize);
    const glyphContext = createGlyphContext();
    const atlas = new GlyphAtlas(
        gl as unknown as WebGL2RenderingContext,
        document.createElement('canvas'),
        glyphContext as unknown as CanvasRenderingContext2D
    );

    return { atlas, gl, glyphContext, loseContext };
}

describe('GlyphAtlas cache key', () => {
    it('bakes a glyph once per character, font size, and font family combination', () => {
        const { atlas, glyphContext } = createAtlas();

        expect(atlas.getGlyph('A', 16, 'monospace')).toBe(atlas.getGlyph('A', 16, 'monospace'));
        expect(glyphContext.fillText).toHaveBeenCalledOnce();
        expect(glyphContext.font).toBe('16px monospace');

        atlas.getGlyph('A', 24, 'monospace');
        expect(glyphContext.fillText).toHaveBeenCalledTimes(2);
        expect(glyphContext.font).toBe('24px monospace');

        atlas.getGlyph('A', 16, 'serif');
        expect(glyphContext.fillText).toHaveBeenCalledTimes(3);
        expect(glyphContext.font).toBe('16px serif');

        atlas.getGlyph('A', 16, 'monospace');
        atlas.getGlyph('A', 24, 'monospace');
        atlas.getGlyph('A', 16, 'serif');
        expect(glyphContext.fillText).toHaveBeenCalledTimes(3);
    });

    it('keeps cached glyphs on their original page after a new page is created', () => {
        const { atlas, gl } = createAtlas(16);

        const first = atlas.getGlyph('A', 16, 'monospace');
        const second = atlas.getGlyph('B', 16, 'monospace');

        expect(first.page).not.toBe(second.page);
        expect(gl.createTexture).toHaveBeenCalledTimes(2);
        expect(atlas.getGlyph('A', 16, 'monospace')).toBe(first);
        expect(atlas.getFirstPage()).toBe(first.page);
    });
});

describe('WebGLRenderer glyph cache invalidation', () => {
    it('re-bakes a glyph on the first frame after a font size change and reuses it after that', () => {
        const { renderer, initialize, gl, glyphContext } = createWebGLFixture(16);
        initialize();

        const characters = [{ x: 0, y: 0, char: 'A' }];
        renderer.render(characters, renderRegion);
        renderer.render(characters, renderRegion);
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(1);

        renderer.options = { ...webglOptions, fontSize: 24 };
        renderer.render(characters, renderRegion);
        expect(glyphContext.font).toBe('24px monospace');
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);

        renderer.render(characters, renderRegion);
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);
    });

    it('re-bakes a glyph on the first frame after a font family change and reuses it after that', () => {
        const { renderer, initialize, gl, glyphContext } = createWebGLFixture(16);
        initialize();

        const characters = [{ x: 0, y: 0, char: 'A' }];
        renderer.render(characters, renderRegion);
        renderer.options = { ...webglOptions, fontFamily: 'serif' };
        renderer.render(characters, renderRegion);
        expect(glyphContext.font).toBe('16px serif');
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);

        renderer.render(characters, renderRegion);
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);
    });

    it('binds each page texture for its own batch while preserving painter order', () => {
        const { renderer, initialize, gl } = createWebGLFixture(16);
        initialize();

        renderer.render([
            { x: 0, y: 0, char: 'A' },
            { x: 0, y: 0, char: 'B' },
            { x: 0, y: 0, char: 'A' }
        ], renderRegion);

        const textures = gl.createTexture.mock.results.map(result => result.value as object);
        expect(gl.createTexture).toHaveBeenCalledTimes(2);
        expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(3);

        const drawTextureBinds = (gl.bindTexture.mock.calls as Array<[number, object]>)
            .map(call => call[1])
            .filter(texture => textures.includes(texture));
        expect(drawTextureBinds.slice(-3)).toEqual([textures[0], textures[1], textures[0]]);
    });
});

describe('WebGLRenderer post-destroy calls', () => {
    it('ignores clear, render, and resize after destruction without drawing', () => {
        const { renderer, initialize, gl } = createWebGLFixture();
        initialize();
        renderer.destroy();

        expect(() => {
            renderer.clear('white');
            renderer.render([{ x: 0, y: 0, char: 'A' }], renderRegion);
            renderer.resize(20, 20);
        }).not.toThrow();
        expect(gl.drawArraysInstanced).not.toHaveBeenCalled();
        expect(gl.texSubImage2D).not.toHaveBeenCalled();
    });

    it('is safe to destroy a renderer that was never initialized', () => {
        const renderer = new WebGLRenderer();
        expect(() => {
            renderer.destroy();
            renderer.destroy();
            renderer.clear('white');
            renderer.render([], renderRegion);
            renderer.resize(10, 10);
        }).not.toThrow();
    });
});
