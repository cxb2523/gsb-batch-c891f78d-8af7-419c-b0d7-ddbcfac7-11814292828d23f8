/**
 * src/basic.graph.animation.test.ts
 *
 * Tests for the coordination between the entry animation loop, draw() and
 * removeLineByLabel(). The environment is faked: a controllable
 * requestAnimationFrame/cancelAnimationFrame pair drives the animation, while
 * minimal canvas / DOM stubs let BasicGraph construct without a browser.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import BasicGraph, { BasicGraphOptions } from "./basic.graph";
import Line from "./core/line";
import { DataSource } from "./core/data-manager";
import { easeOutCubic, linearEasing } from "./core/animation";
import config from "./config";

/* ------------------------------------------------------------------ */
/* Fakes                                                               */
/* ------------------------------------------------------------------ */

type FrameCallback = (time: number) => void;

type FakeRafControls = {
    requestFrame: ReturnType<typeof vi.fn>;
    cancelFrame: ReturnType<typeof vi.fn>;
    pendingCount: () => number;
    flushFrames: (count: number, frameDuration?: number) => void;
    now: () => number;
    resetClock: () => void;
};

/**
 * Installs controllable requestAnimationFrame / cancelAnimationFrame /
 * performance.now globals. Scheduled callbacks only run when flushFrames()
 * is invoked, so tests can inspect state between frames.
 */
function installFakeRaf(options?: { leaky?: boolean }): FakeRafControls {
    let queued = new Map<number, FrameCallback>();
    let nextId = 1;
    let currentTime = 0;

    const requestFrame = vi.fn((callback: FrameCallback): number => {
        const id = nextId++;
        queued.set(id, callback);
        return id;
    });

    const cancelFrame = vi.fn((id: number): void => {
        if (options?.leaky) {
            // Intentionally keep the callback queued: the graph must still
            // invalidate it through its generation token.
            return;
        }
        queued.delete(id);
    });

    const flushFrames = (count: number, frameDuration: number = 400) => {
        for (let i = 0; i < count; i++) {
            currentTime += frameDuration;
            const due = [...queued.entries()];
            queued = new Map();
            for (const [, callback] of due) {
                callback(currentTime);
            }
        }
    };

    globalThis.requestAnimationFrame =
        requestFrame as unknown as typeof globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame =
        cancelFrame as unknown as typeof globalThis.cancelAnimationFrame;
    globalThis.performance = {
        ...globalThis.performance,
        now: () => currentTime,
    };

    return {
        requestFrame,
        cancelFrame,
        pendingCount: () => queued.size,
        flushFrames,
        now: () => currentTime,
        resetClock: () => {
            currentTime = 0;
        },
    };
}

/** Minimal CanvasRenderingContext2D stub: records nothing, rejects nothing. */
function createFakeContext() {
    const noop = () => vi.fn();
    const context = {
        // writable style properties touched by the drawing code
        lineWidth: 1,
        strokeStyle: "",
        fillStyle: "",
        textAlign: "",
        font: "10px sans-serif",
        textBaseline: "",
        lineJoin: "",
        globalAlpha: 1,
        shadowColor: "",
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        measureText: vi.fn(() => ({ width: 20 })),
        save: noop(),
        restore: noop(),
        scale: noop(),
        translate: noop(),
        rotate: noop(),
        setTransform: noop(),
        clearRect: noop(),
        setLineDash: noop(),
        beginPath: noop(),
        closePath: noop(),
        moveTo: noop(),
        lineTo: noop(),
        arc: noop(),
        fill: noop(),
        stroke: noop(),
        fillRect: noop(),
        strokeRect: noop(),
        fillText: noop(),
        quadraticCurveTo: noop(),
        bezierCurveTo: noop(),
    };

    return context as unknown as CanvasRenderingContext2D;
}

class FakePath2D {
    moveTo() {}
    lineTo() {}
    quadraticCurveTo() {}
    bezierCurveTo() {}
    closePath() {}
}

class FakeCanvas {
    public width: number = 800;
    public height: number = 600;
    public readonly clientWidth: number = 800;
    public readonly clientHeight: number = 600;
    public readonly nodeName: string = "CANVAS";
    public style: Record<string, string> = {};
    public readonly listeners: Record<
        string,
        EventListenerOrEventListenerObject
    > = {};

    private readonly context: CanvasRenderingContext2D;

    constructor() {
        this.context = createFakeContext();
    }

    getContext = vi.fn((): CanvasRenderingContext2D => this.context);

    addEventListener = vi.fn(
        (type: string, listener: EventListenerOrEventListenerObject) => {
            this.listeners[type] = listener;
        }
    );

    removeEventListener = vi.fn(
        (type: string, listener: EventListenerOrEventListenerObject) => {
            if (this.listeners[type] === listener) {
                delete this.listeners[type];
            }
        }
    );

    getBoundingClientRect = vi.fn(() => ({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
    }));
}

function installFakeDom(canvas: FakeCanvas) {
    const container = {
        childNodes: [canvas],
        style: {} as Record<string, string>,
    };

    globalThis.document = {
        getElementById: vi.fn(() => container),
    } as unknown as Document;

    globalThis.window = {
        devicePixelRatio: 1,
    } as unknown as Window & typeof globalThis;

    globalThis.Path2D = FakePath2D as unknown as typeof Path2D;
}

/* ------------------------------------------------------------------ */
/* Helpers for accessing BasicGraph private state                      */
/* ------------------------------------------------------------------ */

type GraphInternals = {
    lines: Line[];
    animationFrameId: number | null;
    animationGeneration: number;
    animationCompleted: boolean;
};

function internals(graph: BasicGraph): GraphInternals {
    return graph as unknown as GraphInternals;
}

const defaultData: DataSource[] = [
    {
        label: "series-a",
        colour: "#ff0000",
        interpolation: "linear",
        data: [1, 2, 3, 4],
    },
    {
        label: "series-b",
        colour: "#00ff00",
        interpolation: "linear",
        data: [4, 3, 2, 1],
    },
];

function createGraph(
    overrides: Partial<BasicGraphOptions> = {},
    data: DataSource[] = defaultData
): BasicGraph {
    return new BasicGraph(
        "graph",
        {
            animation: {
                enabled: true,
                duration: 1000,
                easing: linearEasing,
            },
            ...overrides,
        },
        data
    );
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

describe("BasicGraph entry animation coordination", () => {
    let canvas: FakeCanvas;
    let raf: FakeRafControls;

    beforeEach(() => {
        canvas = new FakeCanvas();
        raf = installFakeRaf();
        installFakeDom(canvas);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("runs the entry animation to completion and then stops scheduling frames", () => {
        const graph = createGraph();
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();

        // The first frame is scheduled but nothing has been painted yet.
        expect(raf.pendingCount()).toBe(1);
        expect(drawSpy).not.toHaveBeenCalled();

        // duration is 1000ms and each fake frame advances 400ms:
        // 400ms, 800ms (partial), 1200ms (complete).
        raf.flushFrames(3);

        expect(raf.pendingCount()).toBe(0);
        expect(internals(graph).animationCompleted).toBe(true);
        expect(internals(graph).animationFrameId).toBeNull();

        // Final frame draws every line at full progress.
        const lastCalls = drawSpy.mock.calls.slice(-2);
        expect(lastCalls.map((call) => call[0])).toEqual([1, 1]);
    });

    it("cancels the in-progress animation and restarts it when a line is removed", () => {
        const graph = createGraph();
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();
        raf.flushFrames(1); // 400ms into the first run
        drawSpy.mockClear();

        const cancelledBeforeRemoval = raf.cancelFrame.mock.calls.length;
        raf.resetClock();
        graph.removeLineByLabel("series-a");

        // The old frame was cancelled before the lines were rebuilt.
        expect(raf.cancelFrame.mock.calls.length).toBe(
            cancelledBeforeRemoval + 1
        );
        // A fresh run was scheduled from the beginning.
        expect(raf.pendingCount()).toBe(1);
        expect(internals(graph).animationCompleted).toBe(false);
        expect(graph.getLineLabels()).toEqual(["series-b"]);

        raf.flushFrames(1);

        // Only the surviving line is drawn, and the animation restarts at the
        // first frame's progress rather than continuing from 40%.
        const drawnInstances = drawSpy.mock.instances;
        expect(drawnInstances).toHaveLength(1);
        expect(drawnInstances[0]).toBe(internals(graph).lines[0]);
        expect(drawSpy.mock.calls[0]?.[0]).toBeCloseTo(
            linearEasing(400 / 1000),
            10
        );

        // Run to completion: no stale frame keeps the removed series alive.
        raf.flushFrames(2);
        expect(raf.pendingCount()).toBe(0);
        expect(internals(graph).animationCompleted).toBe(true);

        const allDrawnInstances = new Set(drawSpy.mock.instances);
        for (const line of allDrawnInstances) {
            expect(internals(graph).lines).toContain(line);
        }
    });

    it("does not paint stale Line instances even if a cancelled callback still fires", () => {
        const leakyRaf = installFakeRaf({ leaky: true });
        const graph = createGraph();
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();
        leakyRaf.flushFrames(1);

        const linesBeforeRemoval = [...internals(graph).lines];
        graph.removeLineByLabel("series-a");
        drawSpy.mockClear();

        // Flushing runs both the superseded (leaked) callback and the new one.
        leakyRaf.flushFrames(1);

        // The stale callback returned through its generation guard and only
        // the rebuilt line set was painted.
        for (const instance of drawSpy.mock.instances) {
            expect(linesBeforeRemoval).not.toContain(instance);
        }
        expect(internals(graph).lines).toHaveLength(1);
        expect(drawSpy.mock.instances).toEqual([internals(graph).lines[0]]);
    });

    it("restarts the entry animation when draw() is called again mid-animation", () => {
        const graph = createGraph();
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();
        raf.flushFrames(2); // 800ms into the first run
        drawSpy.mockClear();

        // Restart the run from a zeroed clock, as a freshly scheduled
        // animation would on a real page.
        raf.resetClock();
        graph.draw();

        // Old run cancelled, new run scheduled.
        expect(raf.pendingCount()).toBe(1);
        expect(internals(graph).animationCompleted).toBe(false);

        raf.flushFrames(1);

        // The restarted run measures progress from zero again.
        expect(drawSpy.mock.calls).toHaveLength(2);
        expect(drawSpy.mock.calls[0]?.[0]).toBeCloseTo(
            linearEasing(400 / 1000),
            10
        );
        // Both instances belong to the freshly rebuilt line collection.
        for (const instance of drawSpy.mock.instances) {
            expect(internals(graph).lines).toContain(instance);
        }

        raf.flushFrames(2);
        expect(raf.pendingCount()).toBe(0);
        expect(internals(graph).animationCompleted).toBe(true);
    });

    it("does not replay the animation when draw() is called after completion", () => {
        const graph = createGraph();
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();
        raf.flushFrames(3);
        expect(internals(graph).animationCompleted).toBe(true);

        const requestCount = raf.requestFrame.mock.calls.length;
        drawSpy.mockClear();

        graph.draw();

        // No new animation frame, lines are rendered immediately at progress 1.
        expect(raf.requestFrame.mock.calls.length).toBe(requestCount);
        expect(raf.pendingCount()).toBe(0);
        expect(drawSpy.mock.calls.map((call) => call[0])).toEqual([1, 1]);
    });

    it("keeps animating without error when the last remaining line is removed mid-run", () => {
        const graph = createGraph({}, [defaultData[0]!]);

        graph.draw();
        raf.flushFrames(1);

        expect(() => graph.removeLineByLabel("series-a")).not.toThrow();
        expect(internals(graph).lines).toHaveLength(0);
        expect(raf.pendingCount()).toBe(1);

        expect(() => raf.flushFrames(3)).not.toThrow();
        expect(raf.pendingCount()).toBe(0);
        expect(internals(graph).animationCompleted).toBe(true);
    });

    it("destroy() cancels the pending frame and invalidates any lingering callback", () => {
        const leakyRaf = installFakeRaf({ leaky: true });
        const graph = createGraph();
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();
        leakyRaf.flushFrames(1);
        drawSpy.mockClear();

        graph.destroy();

        expect(internals(graph).animationFrameId).toBeNull();
        expect(leakyRaf.cancelFrame).toHaveBeenCalled();

        // Even if the environment still delivers the queued callback, the
        // generation guard stops it touching the canvas or the lines.
        expect(() => leakyRaf.flushFrames(2)).not.toThrow();
        expect(drawSpy).not.toHaveBeenCalled();
        expect(leakyRaf.pendingCount()).toBe(0);
    });

    it("destroy() tears down the tooltip as well as the animation frame", () => {
        const graph = createGraph({
            tooltip: { enabled: true },
        });

        graph.draw();
        expect(raf.pendingCount()).toBe(1);

        graph.destroy();

        expect(internals(graph).animationFrameId).toBeNull();
        expect(canvas.removeEventListener).toHaveBeenCalled();
        // Flushing any leaked frame must remain a no-op.
        expect(() => raf.flushFrames(2)).not.toThrow();
    });

    it("keeps the assertion error when removing a missing label and leaves no animation running", () => {
        const originalWarnOnFailedAssert = config.warnOnFailedAssert;
        config.warnOnFailedAssert = false;

        try {
            const graph = createGraph();
            graph.draw();
            raf.flushFrames(1);

            expect(() => graph.removeLineByLabel("does-not-exist")).toThrow(
                "Assertion failed: No line with label 'does-not-exist' found on this graph."
            );

            // No new run was started and nothing remains scheduled.
            expect(raf.pendingCount()).toBe(0);
            expect(internals(graph).animationFrameId).toBeNull();
            expect(() => raf.flushFrames(3)).not.toThrow();
            expect(raf.pendingCount()).toBe(0);
        } finally {
            config.warnOnFailedAssert = originalWarnOnFailedAssert;
        }
    });

    it("warns (instead of throwing) for a missing label while still cancelling the running loop", () => {
        const originalWarnOnFailedAssert = config.warnOnFailedAssert;
        config.warnOnFailedAssert = true;
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const traceSpy = vi
            .spyOn(console, "trace")
            .mockImplementation(() => {});

        try {
            const graph = createGraph();
            graph.draw();
            raf.flushFrames(1);

            expect(() => graph.removeLineByLabel("missing")).not.toThrow();
            expect(warnSpy).toHaveBeenCalledWith(
                "Assertion failed: No line with label 'missing' found on this graph."
            );
            expect(traceSpy).toHaveBeenCalled();
            expect(raf.pendingCount()).toBe(0);
            expect(internals(graph).animationFrameId).toBeNull();
        } finally {
            config.warnOnFailedAssert = originalWarnOnFailedAssert;
        }
    });

    it("draws statically at full progress without scheduling frames when animation is disabled", () => {
        const graph = createGraph({ animation: { enabled: false } });
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();

        expect(raf.requestFrame).not.toHaveBeenCalled();
        expect(raf.pendingCount()).toBe(0);
        expect(drawSpy.mock.calls.map((call) => call[0])).toEqual([1, 1]);
    });

    it("uses the configured easing function while animating", () => {
        const graph = createGraph({
            animation: { enabled: true, duration: 1000, easing: easeOutCubic },
        });
        const drawSpy = vi.spyOn(Line.prototype, "draw");

        graph.draw();
        raf.flushFrames(1);

        expect(drawSpy.mock.calls[0]?.[0]).toBeCloseTo(
            easeOutCubic(400 / 1000),
            10
        );
    });
});
