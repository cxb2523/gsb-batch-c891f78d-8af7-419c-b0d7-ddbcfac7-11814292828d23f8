import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToQueue, clearQueue, dequeue, emit, getQueueHead, removeFromQueue, subscribe } from "../src/lib/queue";
import { MockSpeechSynthesisUtterance } from "./setup";

function makeItem(instanceId?: string) {
  const utterance = new MockSpeechSynthesisUtterance("hello");
  return {
    text: "hello",
    utterance: utterance as unknown as SpeechSynthesisUtterance,
    setSpeechStatus: vi.fn(),
    ...(instanceId ? { instanceId } : {}),
  };
}

function snapshot() {
  let received: unknown[] = [];
  emit((queue) => (received = queue));
  return received;
}

beforeEach(() => {
  // Reset the shared singleton between tests.
  clearQueue();
});

describe("queue singleton scoping", () => {
  it("tags entries with an optional owning instance id", () => {
    const itemA = makeItem("instance-a");
    addToQueue(itemA);
    expect(getQueueHead()?.instanceId).toBe("instance-a");
  });

  it("clearQueue with instanceId only removes entries of that instance", () => {
    const itemA1 = makeItem("instance-a");
    const itemB = makeItem("instance-b");
    const itemA2 = makeItem("instance-a");
    addToQueue(itemA1);
    addToQueue(itemB);
    addToQueue(itemA2);

    clearQueue(false, 0, false, "instance-a");

    expect(getQueueHead()).toBe(itemB);
    expect(itemA1.setSpeechStatus).toHaveBeenCalledWith("stopped");
    expect(itemA2.setSpeechStatus).toHaveBeenCalledWith("stopped");
    expect(itemB.setSpeechStatus).not.toHaveBeenCalled();
  });

  it("clearQueue without instanceId keeps the legacy global behavior", () => {
    const legacy = makeItem();
    const owned = makeItem("instance-a");
    addToQueue(legacy);
    addToQueue(owned);

    clearQueue();

    expect(getQueueHead()).toBeUndefined();
    expect(legacy.setSpeechStatus).toHaveBeenCalledWith("stopped");
    expect(owned.setSpeechStatus).toHaveBeenCalledWith("stopped");
  });

  it("clearQueue is idempotent: clearing an empty/foreign scope does not emit", () => {
    addToQueue(makeItem("instance-a"));
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);

    clearQueue(false, 0, false, "instance-b");
    expect(listener).not.toHaveBeenCalled();
    expect(getQueueHead()?.instanceId).toBe("instance-a");

    clearQueue(false, 0, false, "instance-b");
    expect(listener).not.toHaveBeenCalled();

    unsubscribe();
  });

  it("removeFromQueue with a scope never touches another instance's entry", () => {
    const itemA = makeItem("instance-a");
    const itemB = makeItem("instance-b");
    addToQueue(itemA);
    addToQueue(itemB);

    // Instance B tries to remove A's speaking entry by utterance reference.
    removeFromQueue(itemA.utterance, undefined, "instance-b");
    expect(getQueueHead()).toBe(itemA);

    removeFromQueue(itemA.utterance, undefined, "instance-a");
    expect(getQueueHead()).toBe(itemB);
  });

  it("removeFromQueue by numeric index stays globally compatible", () => {
    const itemA = makeItem("instance-a");
    const itemB = makeItem("instance-b");
    addToQueue(itemA);
    addToQueue(itemB);

    removeFromQueue(1);
    expect(getQueueHead()).toBe(itemA);
    expect(itemB.setSpeechStatus).toHaveBeenCalledWith("stopped");
  });

  it("removeFromQueue is idempotent: a missing entry neither emits nor throws", () => {
    addToQueue(makeItem("instance-a"));
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);

    const ghost = new MockSpeechSynthesisUtterance("ghost");
    removeFromQueue(ghost as unknown as SpeechSynthesisUtterance, undefined, "instance-a");
    removeFromQueue(ghost as unknown as SpeechSynthesisUtterance, undefined, "instance-a");

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("preserves the legacy clearQueueHook semantics: all entries removed, head entry is not status-updated", () => {
    const head = makeItem("instance-a");
    const queued = makeItem("instance-b");
    addToQueue(head);
    addToQueue(queued);

    // Equivalent of clearQueueHook: cancel speech, start=1, force an event.
    clearQueue(true, 1, true);

    expect(getQueueHead()).toBeUndefined();
    // The head entry is torn down by its own speech events, so clearQueue must
    // not double-update its status. Queued entries do get "stopped".
    expect(head.setSpeechStatus).not.toHaveBeenCalled();
    expect(queued.setSpeechStatus).toHaveBeenCalledWith("stopped");
  });

  it("scoped clearQueue still removes every matching entry regardless of the start gate", () => {
    const headA = makeItem("instance-a");
    const headB = makeItem("instance-b");
    const queuedB = makeItem("instance-b");
    addToQueue(headA);
    addToQueue(headB);
    addToQueue(queuedB);

    clearQueue(false, 1, false, "instance-b");

    expect(getQueueHead()).toBe(headA);
    expect(snapshot()).toHaveLength(1);
    // Index 1 is at/after the start gate, so it receives a status update; both
    // B entries are nevertheless removed.
    expect(headB.setSpeechStatus).toHaveBeenCalledWith("stopped");
    expect(queuedB.setSpeechStatus).toHaveBeenCalledWith("stopped");
    expect(headA.setSpeechStatus).not.toHaveBeenCalled();
  });

  it("dequeue removes numeric entries without breaking other instances", () => {
    const itemA = makeItem("instance-a");
    const itemB = makeItem("instance-b");
    const itemC = makeItem("instance-c");
    addToQueue(itemA);
    addToQueue(itemB);
    addToQueue(itemC);

    dequeue(1);
    expect(snapshot()).toHaveLength(2);
    expect(getQueueHead()).toBe(itemA);
  });

  it("exposes snapshots with the original field structure only", () => {
    addToQueue(makeItem("instance-a"));
    const queue = snapshot();
    expect(queue).toEqual([
      {
        text: "hello",
        pitch: 1,
        rate: 1,
        volume: 1,
        lang: "",
        voice: null,
      },
    ]);
    expect(queue[0]).not.toHaveProperty("instanceId");
    expect(queue[0]).not.toHaveProperty("setSpeechStatus");
  });
});
