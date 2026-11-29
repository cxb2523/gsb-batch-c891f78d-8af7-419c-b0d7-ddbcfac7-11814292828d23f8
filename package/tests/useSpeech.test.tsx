import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQueue, useSpeech } from "../src/hooks";
import { flushSpeechEvents, mockSpeechSynthesis } from "./setup";

beforeEach(() => {
  mockSpeechSynthesis.queue.length = 0;
  mockSpeechSynthesis.speaking = false;
  mockSpeechSynthesis.pending = false;
  mockSpeechSynthesis.paused = false;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function flush() {
  return act(async () => {
    await vi.runAllTimersAsync();
    await flushSpeechEvents();
  });
}

describe("useSpeech multi-instance behavior", () => {
  it("keeps the current sentence running and applies new rate to the next utterance", async () => {
    // useQueue is a live subscriber, so it must be mounted before any start().
    const queueView = renderHook(() => useQueue());
    const onStartA = vi.fn();

    const first = renderHook(({ rate }) => useSpeech({ text: "First sentence text", rate, onStart: onStartA }), {
      initialProps: { rate: 1 },
    });
    const second = renderHook(({ rate }) => useSpeech({ text: "Second sentence text", rate, preserveUtteranceQueue: true }), {
      initialProps: { rate: 1 },
    });

    act(() => first.result.current.start());
    await flush();
    act(() => second.result.current.start());
    await flush();

    expect(queueView.result.current.queue).toHaveLength(2);
    const speakingUtterance = mockSpeechSynthesis.queue[0]!;
    expect(speakingUtterance.rate).toBe(1);
    const startEventsBeforeUpdate = onStartA.mock.calls.length;

    // Hot update: only utterance properties change, speech is never canceled
    // and the current utterance is not restarted.
    const cancelSpy = vi.spyOn(mockSpeechSynthesis, "cancel");
    first.rerender({ rate: 2 });
    second.rerender({ rate: 2 });
    await flush();

    expect(cancelSpy).not.toHaveBeenCalled();
    // The same utterance object remains the one in flight — no restart, no re-enqueue.
    expect(mockSpeechSynthesis.queue[0]).toBe(speakingUtterance);
    expect(mockSpeechSynthesis.speaking).toBe(true);
    expect(onStartA).toHaveBeenCalledTimes(startEventsBeforeUpdate);
    // Its property was updated in place (the utterance keeps speaking without interruption).
    expect(speakingUtterance.rate).toBe(2);
    // The queued entry for the second instance also carries the new rate.
    expect(queueView.result.current.queue[1]!.rate).toBe(2);
    // Snapshot entry count is unchanged and field structure intact.
    expect(queueView.result.current.queue).toHaveLength(2);
    expect(queueView.result.current.queue[1]).toMatchObject({ text: "Second sentence text", rate: 2 });

    // First instance finishes naturally; second instance starts with the new rate.
    act(() => mockSpeechSynthesis.endCurrent());
    await flush();
    expect(mockSpeechSynthesis.queue[0]!.rate).toBe(2);

    first.unmount();
    second.unmount();
    queueView.unmount();
  });

  it("does not clear another instance's queue when starting without preserveUtteranceQueue", async () => {
    const queueView = renderHook(() => useQueue());
    const first = renderHook(() => useSpeech({ text: "First instance text" }));
    const second = renderHook(() => useSpeech({ text: "Second instance text" }));

    act(() => first.result.current.start());
    await flush();
    act(() => second.result.current.start());
    await flush();

    expect(queueView.result.current.queue).toHaveLength(2);

    // Starting the second instance again must only replace its own entry.
    act(() => second.result.current.start());
    await flush();
    expect(queueView.result.current.queue).toHaveLength(2);
    expect(queueView.result.current.queue[0]!.text).toBe("First instance text");
    expect(queueView.result.current.queue[1]!.text).toBe("Second instance text");

    first.unmount();
    second.unmount();
    queueView.unmount();
  });

  it("restarting the speaking instance never orphans the new entry when another instance is queued", async () => {
    const queueView = renderHook(() => useQueue());
    const first = renderHook(() => useSpeech({ text: "First instance text", preserveUtteranceQueue: true }));
    const second = renderHook(() => useSpeech({ text: "Second instance text" }));

    act(() => first.result.current.start());
    await flush();
    act(() => second.result.current.start());
    await flush();
    expect(queueView.result.current.queue).toHaveLength(2);

    // Second instance reaches the head and starts speaking.
    act(() => mockSpeechSynthesis.endCurrent());
    await flush();
    expect(queueView.result.current.queue.map(({ text }) => text)).toEqual(["Second instance text"]);

    // First re-enters the queue while the second is speaking.
    act(() => first.result.current.start());
    await flush();
    expect(queueView.result.current.queue).toHaveLength(2);

    // Restarting the currently speaking instance: its old entry is replaced but
    // the old utterance is still the one held by the synth.
    act(() => second.result.current.start());
    await flush();
    expect(queueView.result.current.queue).toHaveLength(2);

    // When the old utterance ends, the freshly attached handlers must remove
    // the new entry and hand speech over to the queued instance — no orphan.
    act(() => mockSpeechSynthesis.endCurrent());
    await flush();
    expect(queueView.result.current.queue).toHaveLength(1);
    expect(queueView.result.current.queue[0]!.text).toBe("First instance text");
    expect(first.result.current.isInQueue).toBe(true);
    expect(mockSpeechSynthesis.speaking).toBe(true);

    first.unmount();
    second.unmount();
    queueView.unmount();
  });

  it("stopping one instance leaves the other instance's entry and snapshot intact", async () => {
    const queueView = renderHook(() => useQueue());
    const first = renderHook(() => useSpeech({ text: "First instance text" }));
    const second = renderHook(() => useSpeech({ text: "Second instance text", preserveUtteranceQueue: true }));

    act(() => first.result.current.start());
    await flush();
    act(() => second.result.current.start());
    await flush();
    expect(queueView.result.current.queue).toHaveLength(2);

    act(() => first.result.current.stop());
    await flush();

    expect(queueView.result.current.queue).toHaveLength(1);
    expect(queueView.result.current.queue[0]!.text).toBe("Second instance text");
    expect(second.result.current.speechStatus).not.toBe("stopped");

    first.unmount();
    second.unmount();
    queueView.unmount();
  });

  it("double stop emits onQueueChange once and leaves an empty queue", async () => {
    const onQueueChange = vi.fn();
    const { result, unmount } = renderHook(() => useSpeech({ text: "Some text to speak", onQueueChange }));

    act(() => result.current.start());
    await flush();
    expect(mockSpeechSynthesis.queue).toHaveLength(1);

    const emissionsAfterStart = onQueueChange.mock.calls.length;
    act(() => result.current.stop());
    act(() => result.current.stop());
    await flush();

    const emissionsAfterStop = onQueueChange.mock.calls.length - emissionsAfterStart;
    expect(emissionsAfterStop).toBe(1);
    expect(mockSpeechSynthesis.queue).toHaveLength(0);
    expect(result.current.speechStatus).toBe("stopped");

    // A third stop after teardown is a complete no-op.
    act(() => result.current.stop());
    expect(onQueueChange.mock.calls.length - emissionsAfterStart).toBe(1);

    unmount();
  });

  it("unmount cleanup is idempotent and never removes other instances", async () => {
    const queueView = renderHook(() => useQueue());
    const first = renderHook(() => useSpeech({ text: "First instance text" }));
    const second = renderHook(() => useSpeech({ text: "Second instance text", preserveUtteranceQueue: true }));

    act(() => first.result.current.start());
    await flush();
    act(() => second.result.current.start());
    await flush();

    first.unmount();
    await flush();
    first.unmount();

    expect(queueView.result.current.queue).toHaveLength(1);
    expect(queueView.result.current.queue[0]!.text).toBe("Second instance text");

    second.unmount();
    queueView.unmount();
  });

  it("stopping a queued instance removes only its own entry without canceling speech", async () => {
    const queueView = renderHook(() => useQueue());
    const first = renderHook(() => useSpeech({ text: "First instance text" }));
    const second = renderHook(() => useSpeech({ text: "Second instance text", preserveUtteranceQueue: true }));

    act(() => first.result.current.start());
    await flush();
    act(() => second.result.current.start());
    await flush();
    expect(second.result.current.speechStatus).toBe("queued");

    const cancelSpy = vi.spyOn(mockSpeechSynthesis, "cancel");
    act(() => second.result.current.stop());
    await flush();

    expect(cancelSpy).not.toHaveBeenCalled();
    expect(queueView.result.current.queue).toHaveLength(1);
    expect(queueView.result.current.queue[0]!.text).toBe("First instance text");
    expect(second.result.current.speechStatus).toBe("stopped");

    first.unmount();
    queueView.unmount();
  });
});
