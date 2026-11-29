/**
 * Mock implementation of the Web Speech API for tests.
 *
 * It mirrors real browser semantics that the library relies on:
 * - `speak` queues utterances; only the head utterance "speaks".
 * - `cancel` fires an `error` event (with `error: "canceled"`) on the
 *   currently speaking utterance only. Utterances that were still queued are
 *   discarded silently, exactly like Chrome/Firefox behave.
 * - Events are dispatched as microtasks so the library's synchronous teardown
 *   runs before any handler observes the cancellation.
 */

export class MockSpeechSynthesisUtterance {
  text = "";
  pitch = 1;
  rate = 1;
  volume = 1;
  lang = "";
  voice: SpeechSynthesisVoice | null = null;
  onstart: ((event?: unknown) => void) | null = null;
  onend: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  onboundary: ((event?: unknown) => void) | null = null;

  constructor(text = "") {
    this.text = text;
  }
}

type Utterance = MockSpeechSynthesisUtterance;

class MockSpeechSynthesis {
  queue: Utterance[] = [];
  speaking = false;
  pending = false;
  paused = false;

  private dispatch(utterance: Utterance, handler: "onstart" | "onend" | "onerror" | "onboundary", event?: unknown) {
    queueMicrotask(() => utterance[handler]?.(event));
  }

  speak(utterance: Utterance) {
    if (this.paused) {
      this.queue.push(utterance);
      return;
    }
    this.queue.push(utterance);
    if (!this.speaking) {
      this.speaking = true;
      this.pending = true;
      this.dispatch(utterance, "onstart");
    }
  }

  cancel() {
    const speaking = this.queue[0];
    this.queue.length = 0;
    this.speaking = false;
    this.pending = false;
    this.paused = false;
    // Only the speaking utterance observes the cancellation.
    if (speaking) this.dispatch(speaking, "onerror", { error: "canceled" });
  }

  pause() {
    if (this.speaking) this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  getVoices(): SpeechSynthesisVoice[] {
    return [];
  }

  addEventListener() {}
  removeEventListener() {}

  /** Test helper: finish the currently speaking utterance naturally. */
  endCurrent() {
    const current = this.queue.shift();
    this.speaking = false;
    this.pending = false;
    if (current) this.dispatch(current, "onend");
    const next = this.queue[0];
    if (next) {
      this.speaking = true;
      this.pending = true;
      this.dispatch(next, "onstart");
    }
  }
}

declare global {
  // eslint-disable-next-line no-var
  var mockSpeechSynthesis: MockSpeechSynthesis;
}

export const mockSpeechSynthesis = new MockSpeechSynthesis();
globalThis.mockSpeechSynthesis = mockSpeechSynthesis;

Object.defineProperty(globalThis.window, "speechSynthesis", {
  value: mockSpeechSynthesis,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
  value: MockSpeechSynthesisUtterance,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis.window, "SpeechSynthesisUtterance", {
  value: MockSpeechSynthesisUtterance,
  configurable: true,
  writable: true,
});

/** Flush all microtask-dispatched speech events. */
export async function flushSpeechEvents() {
  await Promise.resolve();
  await Promise.resolve();
}
