import { cancel } from "@/lib/utils";
import type { CleanupHandler, QueueChangeEventHandler, SpeechQueue, SpeechQueueItem } from "@/types";

const queue: SpeechQueue = [];

const queueListeners: QueueChangeEventHandler[] = [];

function belongsToInstance(item: SpeechQueueItem, instanceId?: string) {
  // No scope given keeps the historical global behavior.
  if (instanceId === undefined) return true;
  // Legacy entries without an owner only respond to global (unscoped) calls.
  return item.instanceId === instanceId;
}

export function addToQueue(item: SpeechQueueItem, callback?: QueueChangeEventHandler) {
  queue.push(item);
  emit(callback);
}

/**
 * Clears the queue. When `instanceId` is provided, only entries owned by that
 * instance are removed; otherwise every entry is removed (global behavior).
 *
 * @param cancelSpeech - cancel speech synthesis before clearing.
 * @param start - entries before this index are removed silently; entries at or
 * after it additionally receive a "stopped" status update.
 * @param emitEvent - emit a queue change event even when nothing was removed.
 * @param instanceId - optional owning instance scope.
 */
export function clearQueue(cancelSpeech = false, start = 0, emitEvent = false, instanceId?: string) {
  const removed: SpeechQueueItem[] = [];
  const remaining: SpeechQueueItem[] = [];

  queue.forEach((item, index) => {
    if (!belongsToInstance(item, instanceId)) {
      remaining.push(item);
      return;
    }
    removed.push(item);
    // Mirror the legacy `start` gate: head entries are removed silently because
    // their own speech events perform the status teardown.
    if (index >= start) item.setSpeechStatus("stopped");
  });

  if (!removed.length) {
    if (emitEvent) emit();
    return;
  }

  if (cancelSpeech) cancel();
  queue.length = 0;
  queue.push(...remaining);
  emit();
}

export const clearQueueHook = () => clearQueue(true, 1, true);

export const clearQueueUnload = () => clearQueue(true, 1);

export function dequeue(index: number = 0) {
  if (index === 0) cancel();
  else removeFromQueue(index);
}

export function emit(callback?: QueueChangeEventHandler) {
  const utteranceQueue = queue.map(({ text, utterance: { pitch, rate, volume, lang, voice } }) => ({ text, pitch, rate, volume, lang, voice }));
  queueListeners.forEach((listener) => listener(utteranceQueue));
  callback?.(utteranceQueue);
}

export function getQueueHead(): SpeechQueueItem | undefined {
  return queue[0];
}

export function removeFromQueue(utterance: SpeechSynthesisUtterance, callback?: QueueChangeEventHandler, instanceId?: string): void;
export function removeFromQueue(utterance: number): void;
export function removeFromQueue(utterance: SpeechSynthesisUtterance | number, callback?: QueueChangeEventHandler, instanceId?: string) {
  const index = typeof utterance === "number" ? utterance : queue.findIndex((item) => item.utterance === utterance && belongsToInstance(item, instanceId));
  if (index === -1) return;
  const [item] = queue.splice(index, 1);
  if (!item) return;
  if (index === 0) {
    // Only interrupt speech when the entry being removed is actually the one
    // speaking for this instance; otherwise another instance owns the voice.
    if (instanceId === undefined || item.instanceId === undefined || item.instanceId === instanceId) cancel();
  } else item.setSpeechStatus("stopped");
  emit(callback);
}

export function speakFromQueue() {
  const item = queue[0];
  if (item) window.speechSynthesis.speak(item.utterance);
}

export function subscribe(callback: QueueChangeEventHandler): CleanupHandler {
  queueListeners.push(callback);
  return () => {
    const index = queueListeners.indexOf(callback);
    if (index !== -1) queueListeners.splice(index, 1);
  };
}
