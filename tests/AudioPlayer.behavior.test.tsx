import React from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AudioPlayer } from "../src/components/AudioPlayer";

/**
 * jsdom does not implement object URLs, AudioContext, requestAnimationFrame or
 * real media playback. The fakes below provide deterministic, observable
 * stand-ins so the player's converged state logic can be exercised end to end.
 */

interface FakeAudioContext {
  decodeAudioData: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  state: string;
}

interface FetchController {
  resolve: () => void;
  promise: Promise<void>;
}

const SRC_A = "https://example.com/audio-a.mp3";
const SRC_B = "https://example.com/audio-b.mp3";
const SRC_C = "https://example.com/audio-c.mp3";

// Distinct byte sizes let the fake decoder tell sources apart.
const blobBytes = (source: string): number => {
  if (source === SRC_A) return 100;
  if (source === SRC_B) return 200;
  return 300;
};

const blobDuration = (source: string): number => {
  if (source === SRC_A) return 10;
  if (source === SRC_B) return 20;
  return 30;
};

describe("AudioPlayer playback state", () => {
  let rafQueue: Map<number, FrameRequestCallback>;
  let rafId: number;
  let createdObjectUrls: string[];
  let revokedObjectUrls: string[];
  let createdContexts: FakeAudioContext[];
  let fetchControllers: Map<string, FetchController>;
  let playSpy: ReturnType<typeof vi.spyOn>;
  let pauseSpy: ReturnType<typeof vi.spyOn>;
  let addEventListenerSpy: ReturnType<typeof vi.spyOn>;
  let getAudio: () => HTMLAudioElement;
  let originalRaf: typeof globalThis.requestAnimationFrame;
  let originalCaf: typeof globalThis.cancelAnimationFrame;
  let originalBlobArrayBuffer: (() => Promise<ArrayBuffer>) | undefined;
  let originalCreateObjectURL: typeof URL.createObjectURL;
  let originalRevokeObjectURL: typeof URL.revokeObjectURL;
  let originalAudioContext: typeof AudioContext | undefined;
  let originalWebkitAudioContext: typeof AudioContext | undefined;

  beforeEach(() => {
    vi.useFakeTimers();

    // jsdom's Blob predates Blob.prototype.arrayBuffer(); the component relies
    // on it to decode audio. Provide a microtask-backed implementation (no
    // FileReader macrotask, which fake timers would not pump).
    originalBlobArrayBuffer = Blob.prototype.arrayBuffer;
    if (!originalBlobArrayBuffer) {
      Blob.prototype.arrayBuffer = function arrayBuffer(): Promise<ArrayBuffer> {
        return Promise.resolve(new ArrayBuffer(this.size));
      };
    }

    // Capture every media element the component creates without replacing the
    // native Audio constructor (a replaced constructor would not produce a
    // real jsdom element with addEventListener/play/pause).
    const audioElements: HTMLAudioElement[] = [];
    const realAddEventListener = EventTarget.prototype.addEventListener;
    addEventListenerSpy = vi
      .spyOn(EventTarget.prototype, "addEventListener")
      .mockImplementation(function (
        this: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | AddEventListenerOptions
      ) {
        if (this instanceof HTMLMediaElement && !audioElements.includes(this)) {
          audioElements.push(this);
        }
        return realAddEventListener.call(this, type, listener, options);
      });
    getAudio = (): HTMLAudioElement => {
      const element = audioElements[0];
      if (!element) throw new Error("Audio element has not been created yet");
      return element;
    };

    rafQueue = new Map();
    rafId = 0;
    originalRaf = globalThis.requestAnimationFrame;
    originalCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafId += 1;
      rafQueue.set(rafId, cb);
      return rafId;
    });
    globalThis.cancelAnimationFrame = vi.fn((id: number) => {
      rafQueue.delete(id);
    });

    createdObjectUrls = [];
    revokedObjectUrls = [];
    originalCreateObjectURL = URL.createObjectURL;
    originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const objectUrl = `blob:fake-${blob.size}`;
      createdObjectUrls.push(objectUrl);
      return objectUrl;
    });
    URL.revokeObjectURL = vi.fn((objectUrl: string) => {
      revokedObjectUrls.push(objectUrl);
    });

    createdContexts = [];
    const FakeAudioContextConstructor = vi.fn(function (
      this: FakeAudioContext
    ) {
      this.state = "running";
      this.decodeAudioData = vi.fn(async (buffer: ArrayBuffer) => {
        // Recover the source through the distinct byte size of its blob.
        const duration =
          buffer.byteLength === blobBytes(SRC_A)
            ? blobDuration(SRC_A)
            : buffer.byteLength === blobBytes(SRC_B)
            ? blobDuration(SRC_B)
            : blobDuration(SRC_C);
        return { duration } as AudioBuffer;
      });
      this.close = vi.fn(() => {
        this.state = "closed";
        return Promise.resolve();
      });
      createdContexts.push(this);
    });
    originalAudioContext = globalThis.AudioContext;
    originalWebkitAudioContext = (
      globalThis as unknown as { webkitAudioContext?: typeof AudioContext }
    ).webkitAudioContext;
    globalThis.AudioContext =
      FakeAudioContextConstructor as unknown as typeof AudioContext;

    fetchControllers = new Map();
    const makeController = (source: string): FetchController => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      const controller: FetchController = { resolve, promise };
      fetchControllers.set(source, controller);
      return controller;
    };
    const fakeFetch = vi.fn((input: RequestInfo | URL) => {
      const source = String(input);
      const controller =
        fetchControllers.get(source) ?? makeController(source);
      return controller.promise.then(async () => {
        const bytes = new Uint8Array(blobBytes(source));
        const blob = new Blob([bytes], { type: "audio/mpeg" });
        return {
          ok: true,
          blob: async () => blob,
        } as Response;
      });
    });
    vi.stubGlobal("fetch", fakeFetch);

    // Media element playback is faked through the prototype: play()/pause()
    // dispatch the same native events a browser would.
    playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(function (this: HTMLMediaElement) {
        this.dispatchEvent(new Event("play"));
        return undefined as unknown as Promise<void>;
      });
    pauseSpy = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(function (this: HTMLMediaElement) {
        this.dispatchEvent(new Event("pause"));
        return undefined;
      });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (originalBlobArrayBuffer) {
      Blob.prototype.arrayBuffer = originalBlobArrayBuffer;
    } else {
      delete (Blob.prototype as Partial<Blob>).arrayBuffer;
    }
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    if (originalAudioContext !== undefined) {
      globalThis.AudioContext = originalAudioContext;
    }
    if (originalWebkitAudioContext !== undefined) {
      (
        globalThis as unknown as { webkitAudioContext?: typeof AudioContext }
      ).webkitAudioContext = originalWebkitAudioContext;
    }
  });

  const resolveSource = async (source: string): Promise<void> => {
    const controller = fetchControllers.get(source);
    if (!controller) throw new Error(`No pending fetch for ${source}`);
    controller.resolve();
    // The component's fetch -> blob -> arrayBuffer -> objectURL -> decode
    // chain spans many microtasks; drain them all inside a single act so the
    // resulting React state updates are flushed together.
    await act(async () => {
      for (let i = 0; i < 50; i += 1) {
        await Promise.resolve();
      }
    });
  };

  /** Runs every currently scheduled animation frame exactly once. */
  const flushFrames = async (): Promise<void> => {
    await act(async () => {
      const pending = Array.from(rafQueue.values());
      rafQueue.clear();
      pending.forEach((cb) => cb(performance.now()));
    });
  };

  const clickPlayPause = async (): Promise<void> => {
    await act(async () => {
      screen.getByTestId("play-pause").click();
    });
  };

  test("switching src stops the old playback, releases its object URL and resets progress", async () => {
    const { rerender } = render(
      <AudioPlayer src={SRC_A} width={350} visualise={false} />
    );
    await resolveSource(SRC_A);

    const firstObjectUrl = createdObjectUrls[0];
    expect(revokedObjectUrls).not.toContain(firstObjectUrl);
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:00");

    // Play source A and let the single time-update loop advance the clock.
    await clickPlayPause();
    expect(playSpy).toHaveBeenCalledTimes(1);
    const audio = getAudio();
    Object.defineProperty(audio, "currentTime", {
      writable: true,
      configurable: true,
      value: 4,
    });
    await flushFrames();
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:04");

    // Switch source while A is playing.
    rerender(<AudioPlayer src={SRC_B} width={350} visualise={false} />);

    // The old audio must be paused and its object URL released immediately.
    expect(pauseSpy).toHaveBeenCalled();
    expect(revokedObjectUrls).toContain(firstObjectUrl);
    // The old element must not carry the old src anymore.
    expect(audio.getAttribute("src")).toBeNull();

    // Progress is reset while the new source is still loading.
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:00");
    expect(rafQueue.size).toBe(0);

    // Once B loads it owns a fresh object URL and its decoded duration.
    await resolveSource(SRC_B);
    const secondObjectUrl = createdObjectUrls[1];
    expect(secondObjectUrl).not.toBe(firstObjectUrl);
    expect(revokedObjectUrls).not.toContain(secondObjectUrl);
    expect(screen.getAllByTestId("timer")[1]).toHaveTextContent("00:20");
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:00");
  });

  test("rapid successive src changes keep only the last source", async () => {
    const { rerender } = render(
      <AudioPlayer src={SRC_A} width={350} visualise={false} />
    );

    // Nothing resolves yet: chain two switches while requests are in flight.
    rerender(<AudioPlayer src={SRC_B} width={350} visualise={false} />);
    rerender(<AudioPlayer src={SRC_C} width={350} visualise={false} />);

    // Resolving the stale A and B responses after C was requested must not
    // affect the player's state.
    await resolveSource(SRC_A);
    await resolveSource(SRC_B);
    expect(screen.getAllByTestId("timer")[1]).toHaveTextContent("00:00");
    expect(createdObjectUrls).toHaveLength(0);

    await resolveSource(SRC_C);

    // Only the final source ever produced an object URL / blob.
    expect(createdObjectUrls).toHaveLength(1);
    expect(createdObjectUrls[0]).toBe("blob:fake-300");
    const audio = getAudio();
    expect(audio.src).toBe("blob:fake-300");
    expect(screen.getAllByTestId("timer")[1]).toHaveTextContent("00:30");

    // Only the surviving source built an AudioContext; stale requests were
    // discarded before reaching the decode stage.
    expect(createdContexts).toHaveLength(1);
    expect(createdContexts[0].state).toBe("running");
  });

  test("with loop off, playback ends at the end and becomes playable again", async () => {
    render(<AudioPlayer src={SRC_A} width={350} loop={false} visualise={false} />);
    await resolveSource(SRC_A);

    await clickPlayPause();
    const audio = getAudio();
    Object.defineProperty(audio, "currentTime", {
      writable: true,
      configurable: true,
      value: 6,
    });
    await flushFrames();
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:06");

    // Simulate natural playback completion with loop disabled.
    await act(async () => {
      audio.dispatchEvent(new Event("ended"));
    });

    // Stopped at the end, then reset to the start so play works again.
    expect(pauseSpy).toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:00");
    // No time-update loop survives the end.
    expect(rafQueue.size).toBe(0);
    // The play/pause control is back to its play affordance.
    expect(screen.getByTestId("play-pause")).toHaveAttribute(
      "title",
      "Play"
    );

    // It can be started again from the beginning.
    await clickPlayPause();
    expect(playSpy).toHaveBeenCalledTimes(2);
  });

  test("with loop on, playback restarts from the beginning on end", async () => {
    render(<AudioPlayer src={SRC_A} width={350} loop={true} visualise={false} />);
    await resolveSource(SRC_A);

    await clickPlayPause();
    const audio = getAudio();
    expect(audio.loop).toBe(true);
    Object.defineProperty(audio, "currentTime", {
      writable: true,
      configurable: true,
      value: 10,
    });
    await flushFrames();

    await act(async () => {
      audio.dispatchEvent(new Event("ended"));
    });

    // Restarted instead of pausing: time reset and play invoked again.
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:00");
  });

  test("no time-update callbacks run after the component unmounts", async () => {
    const { unmount } = render(
      <AudioPlayer src={SRC_A} width={350} visualise={false} />
    );
    await resolveSource(SRC_A);

    await clickPlayPause();
    const audio = getAudio();
    Object.defineProperty(audio, "currentTime", {
      writable: true,
      configurable: true,
      value: 3,
    });
    await flushFrames();
    expect(screen.getAllByTestId("timer")[0]).toHaveTextContent("00:03");

    const scheduledBeforeUnmount = rafQueue.size;
    expect(scheduledBeforeUnmount).toBe(1);
    const cancelSpy = globalThis.cancelAnimationFrame as unknown as ReturnType<
      typeof vi.fn
    >;
    const cancelsBeforeUnmount = cancelSpy.mock.calls.length;

    unmount();

    // Unmount cancels the active frame and schedules no replacement.
    expect(cancelSpy.mock.calls.length).toBeGreaterThan(cancelsBeforeUnmount);
    expect(rafQueue.size).toBe(0);
    // The object URL and AudioContext of the active source are released.
    expect(revokedObjectUrls).toContain(createdObjectUrls[0]);
    expect(createdContexts[0].close).toHaveBeenCalled();
    expect(pauseSpy).toHaveBeenCalled();

    // Advancing time after unmount must not produce any further callbacks.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(rafQueue.size).toBe(0);
  });
});
