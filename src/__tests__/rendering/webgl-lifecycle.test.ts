import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASCIIRenderer } from '../../rendering/ascii-renderer';
import { DummyPattern } from '../../patterns/dummy-pattern';
import { Pattern, type CharacterData } from '../../patterns/pattern';
import { createColorContext, createGlyphContext, createWebGLContext } from './helpers/webgl-fixture';

const webglOptions = {
    color: 'white',
    colorMap: {},
    animated: false,
    animationSpeed: 1,
    fontSize: 16,
    fontFamily: 'monospace',
    backgroundColor: 'black',
    padding: 0,
    rendererType: 'WebGL' as const,
    enableMouseInteraction: false,
    resizeTo: window,
};

class SingleCharacterPattern extends Pattern {
    public static readonly ID = 'single-character';

    public update(): this {
        return this;
    }

    public generate(): CharacterData[] {
        return [{ x: 0, y: 0, char: 'A' }];
    }
}

interface CanvasStub {
    width: number;
    height: number;
    style: Record<string, unknown>;
    getContext: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
    dispatchEvent: ReturnType<typeof vi.fn>;
    getBoundingClientRect: ReturnType<typeof vi.fn>;
    cloneNode: ReturnType<typeof vi.fn>;
    replaceWith: ReturnType<typeof vi.fn>;
}

function createCanvasStub(contexts: Record<string, unknown>): CanvasStub {
    const canvas: CanvasStub = {
        width: 100,
        height: 160,
        style: {},
        getContext: vi.fn((type: string) => contexts[type] ?? null),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0 })),
        cloneNode: vi.fn(),
        replaceWith: vi.fn(),
    };

    return canvas;
}

function create2DContext() {
    return {
        fillStyle: '',
        globalAlpha: 1,
        font: '',
        textBaseline: '',
        fillRect: vi.fn(),
        fillText: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        rotate: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        measureText: vi.fn(() => ({
            width: 10,
            actualBoundingBoxAscent: 12,
            actualBoundingBoxDescent: 4,
        })),
    };
}

function stubCreatedCanvases(contexts: unknown[]) {
    const createElement = vi.spyOn(document, 'createElement');
    let index = 0;

    createElement.mockImplementation((tag: string) => {
        if (tag === 'canvas') {
            const context = contexts[Math.min(index, contexts.length - 1)];
            index++;
            return createCanvasStub({ '2d': context }) as unknown as HTMLCanvasElement;
        }

        return {} as HTMLElement;
    });
}

afterEach(() => vi.restoreAllMocks());

describe('Backend resource lifecycle through ASCIIRenderer', () => {
    it('re-bakes glyphs through setOptions when the font changes and reuses them after that', () => {
        const { gl } = createWebGLContext(1024);
        const glyphContext = createGlyphContext();
        const colorContext = createColorContext();
        const tempContext = create2DContext();

        const canvas = createCanvasStub({ 'webgl2': gl });
        stubCreatedCanvases([glyphContext, colorContext, tempContext]);

        const renderer = new ASCIIRenderer({
            canvas: canvas as unknown as HTMLCanvasElement,
            pattern: new SingleCharacterPattern(),
            options: webglOptions,
        });
        renderer.render();
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(1);

        renderer.setOptions({ fontSize: 24 });
        renderer.render();
        expect(glyphContext.font).toBe('24px monospace');
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);

        renderer.render();
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);
    });

    it('releases the WebGL atlas, shaders, buffers, program, and context once when switching to 2D', () => {
        const { gl, loseContext } = createWebGLContext(1024);
        const glyphContext = createGlyphContext();
        const colorContext = createColorContext();
        const tempContext = create2DContext();
        const canvasContext = create2DContext();

        const replacement = createCanvasStub({ '2d': canvasContext });
        const canvas = createCanvasStub({ 'webgl2': gl, '2d': canvasContext });
        canvas.cloneNode.mockReturnValue(replacement);
        stubCreatedCanvases([glyphContext, colorContext, tempContext]);

        const renderer = new ASCIIRenderer({
            canvas: canvas as unknown as HTMLCanvasElement,
            pattern: new SingleCharacterPattern(),
            options: webglOptions,
        });
        renderer.render();
        expect(gl.drawArraysInstanced).toHaveBeenCalled();

        renderer.setOptions({ rendererType: '2D' });

        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(gl.deleteShader).toHaveBeenCalledTimes(2);
        expect(gl.deleteProgram).toHaveBeenCalledOnce();
        expect(gl.deleteBuffer).toHaveBeenCalledOnce();
        expect(gl.deleteVertexArray).toHaveBeenCalledOnce();
        expect(loseContext).toHaveBeenCalledOnce();
        expect(canvas.replaceWith).toHaveBeenCalledWith(replacement);

        const drawsBeforeSwitch = gl.drawArraysInstanced.mock.calls.length;
        renderer.render();
        expect(canvasContext.fillText).toHaveBeenCalledWith('A', 0, 0);
        expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(drawsBeforeSwitch);

        renderer.destroy();
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(loseContext).toHaveBeenCalledOnce();
    });

    it('releases every allocated WebGL resource once and falls back to drawing with 2D after an atlas failure', () => {
        const { gl, loseContext } = createWebGLContext(1024);
        gl.texImage2D.mockImplementationOnce(() => { throw new Error('texture failure'); });
        const glyphContext = createGlyphContext();
        const colorContext = createColorContext();
        const tempContext = create2DContext();
        const canvasContext = create2DContext();

        const replacement = createCanvasStub({ '2d': canvasContext });
        const canvas = createCanvasStub({ 'webgl2': gl, '2d': canvasContext });
        canvas.cloneNode.mockReturnValue(replacement);
        stubCreatedCanvases([glyphContext, colorContext, tempContext]);
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        const renderer = new ASCIIRenderer({
            canvas: canvas as unknown as HTMLCanvasElement,
            pattern: new SingleCharacterPattern(),
            options: webglOptions,
        });

        expect(renderer.options.rendererType).toBe('2D');
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(gl.deleteShader).toHaveBeenCalledTimes(2);
        expect(gl.deleteProgram).toHaveBeenCalledOnce();
        expect(gl.deleteBuffer).toHaveBeenCalledOnce();
        expect(gl.deleteVertexArray).toHaveBeenCalledOnce();
        expect(loseContext).toHaveBeenCalledOnce();

        renderer.render();
        expect(canvasContext.fillText).toHaveBeenCalledWith('A', 0, 0);

        renderer.destroy();
        expect(gl.deleteShader).toHaveBeenCalledTimes(2);
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(loseContext).toHaveBeenCalledOnce();
    });

    it('does not release WebGL resources twice when destruction follows a fallback', () => {
        const { gl, loseContext } = createWebGLContext(1024);
        gl.createVertexArray.mockImplementationOnce(() => null as unknown as object);
        const glyphContext = createGlyphContext();
        const colorContext = createColorContext();
        const tempContext = create2DContext();
        const canvasContext = create2DContext();

        const replacement = createCanvasStub({ '2d': canvasContext });
        const canvas = createCanvasStub({ 'webgl2': gl, '2d': canvasContext });
        canvas.cloneNode.mockReturnValue(replacement);
        stubCreatedCanvases([glyphContext, colorContext, tempContext]);
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        const renderer = new ASCIIRenderer({
            canvas: canvas as unknown as HTMLCanvasElement,
            pattern: new DummyPattern(),
            options: webglOptions,
        });

        expect(renderer.options.rendererType).toBe('2D');
        expect(gl.deleteShader).toHaveBeenCalledTimes(2);
        expect(gl.deleteTexture).not.toHaveBeenCalled();

        renderer.render();
        renderer.destroy();
        renderer.destroy();
        expect(gl.deleteShader).toHaveBeenCalledTimes(2);
        expect(loseContext).toHaveBeenCalledOnce();
    });

    it('releases WebGL resources once when destroyed twice and leaves drawing stopped', () => {
        const { gl, loseContext } = createWebGLContext(1024);
        const glyphContext = createGlyphContext();
        const colorContext = createColorContext();
        const tempContext = create2DContext();

        const canvas = createCanvasStub({ 'webgl2': gl });
        stubCreatedCanvases([glyphContext, colorContext, tempContext]);

        const renderer = new ASCIIRenderer({
            canvas: canvas as unknown as HTMLCanvasElement,
            pattern: new SingleCharacterPattern(),
            options: webglOptions,
        });
        renderer.render();
        const draws = gl.drawArraysInstanced.mock.calls.length;
        renderer.destroy();
        expect(() => renderer.destroy()).not.toThrow();

        expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(draws);
        expect(loseContext).toHaveBeenCalledOnce();
        expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(gl.deleteShader).toHaveBeenCalledTimes(2);
    });
});
