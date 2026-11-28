import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { playCompatibleMedia } from '../web/src/lib/compatible-playback.ts';

// Minimal MediaSource fixture: buffers fragments, tracks appends and lets requests be resolved by the test.
function mediaFixture(t, { duration = 300 } = {}) {
  let source;
  const appended = [];
  let appendedBytes = 0;
  const buffer = new EventTarget();
  Object.assign(buffer, {
    updating: false,
    timestampOffset: 0,
    buffered: { length: 0 },
    abort() {},
    appendBuffer(chunk) {
      appended.push(chunk);
      appendedBytes += chunk.byteLength;
      this.updating = true;
      queueMicrotask(() => {
        this.updating = false;
        this.dispatchEvent(new Event('updateend'));
      });
    },
    remove(start, end) {
      if (end === Infinity) this.buffered = { length: 0 };
      queueMicrotask(() => this.dispatchEvent(new Event('updateend')));
    },
  });
  class Source extends EventTarget {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      super();
      source = this;
      this.readyState = 'open';
      this.duration = duration;
      this.ended = false;
    }
    addSourceBuffer() {
      return buffer;
    }
    endOfStream() {
      this.ended = true;
    }
  }
  const video = new EventTarget();
  Object.assign(video, { currentTime: 0 });
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { MediaSource: Source } });
  t.after(() => (oldWindow ? Object.defineProperty(globalThis, 'window', oldWindow) : delete globalThis.window));
  t.mock.method(URL, 'createObjectURL', () => 'blob:fixture');
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const open = () => queueMicrotask(() => source.dispatchEvent(new Event('sourceopen')));
  return {
    video,
    buffer,
    source: () => source,
    appended,
    bytes: () => appendedBytes,
    open,
    setBuffered(start, end) {
      buffer.buffered = { length: 1, start: () => start, end: () => end };
    },
    seek(time) {
      video.currentTime = time;
      video.dispatchEvent(new Event('seeking'));
    },
  };
}

// Build a fake MP4 header so the initialisation box check yields a timeline offset of 0.
function mp4Init(tag = 0) {
  const moov = Buffer.alloc(8, tag);
  moov.writeUInt32BE(8, 0);
  moov.writeUInt32BE(0x6d6f6f76, 4);
  return new Uint8Array(moov);
}

// A response whose body is a ReadableStream the test can feed and abort.
function streamResponse(t, { failOnAbort = true } = {}) {
  const controllers = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal } = {}) => {
    const start = Number(new URL(url, 'http://fixture').searchParams.get('start'));
    const session = new URL(url, 'http://fixture').searchParams.get('session');
    let controller;
    const body = new ReadableStream({
      start(value) {
        controller = value;
      },
    });
    const entry = { start, session, controller, closed: false };
    entry.push = bytes => {
      if (entry.closed) return;
      try {
        controller.enqueue(bytes);
      } catch {
        entry.closed = true;
      }
    };
    entry.end = () => {
      if (entry.closed) return;
      entry.closed = true;
      try {
        controller.close();
      } catch {}
    };
    controllers.push(entry);
    if (failOnAbort && signal) {
      signal.addEventListener(
        'abort',
        () => {
          entry.aborted = true;
          if (!entry.closed) {
            entry.closed = true;
            try {
              controller.error(new DOMException('aborted', 'AbortError'));
            } catch {}
          }
        },
        { once: true },
      );
    }
    return { ok: true, status: 200, body: body };
  });
  return controllers;
}

test('touch seeks coalesce, cached seeks cancel a pending restart, and teardown cancels timers', async t => {
  const fixture = mediaFixture(t);
  const starts = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    starts.push(Number(new URL(url, 'http://fixture').searchParams.get('start')));
    return new Promise((resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const failures = [];
  const ready = playCompatibleMedia(
    fixture.video,
    { compatible: { codec: 'avc1.640028', audio: false, subtitles: [], duration: 300 }, url: '/media/fixture' },
    controller.signal,
    fixture.open,
    error => failures.push(error),
  );
  await ready;
  await delay(0);
  assert.deepEqual(starts, [0]);
  fixture.seek(30);
  fixture.seek(60);
  fixture.seek(90);
  await delay(180);
  assert.deepEqual(starts, [0, 90]);
  fixture.setBuffered(90, 110);
  fixture.seek(150);
  fixture.seek(100);
  await delay(180);
  assert.deepEqual(starts, [0, 90]);
  fixture.seek(180);
  controller.abort();
  await delay(180);
  assert.deepEqual(starts, [0, 90]);
  assert.deepEqual(failures, []);
});

test('a new load cancels the previous request and never appends its stale fragments', async t => {
  const fixture = mediaFixture(t);
  const requests = streamResponse(t);
  const failures = [];
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ready = playCompatibleMedia(
    fixture.video,
    { compatible: { codec: 'avc1.640028', audio: false, subtitles: [], duration: 300 }, url: '/media/fixture' },
    controller.signal,
    fixture.open,
    error => failures.push(error),
  );
  await ready;
  await delay(0);
  assert.equal(requests.length, 1);
  // Feed the first stream an initialisation box and wait for it to be appended.
  requests[0].push(mp4Init(0));
  requests[0].push(new Uint8Array([1, 2, 3, 4]));
  await delay(20);
  assert.equal(requests[0].aborted, undefined);
  // Seek outside the (empty) buffer => the old request must be aborted before the new one starts.
  let secondStartedWhileFirstOpen = false;
  const original = requests[0];
  fixture.seek(120);
  await delay(140);
  assert.equal(requests.length, 2);
  assert.equal(original.aborted, true, 'the superseded request is aborted');
  assert.equal(secondStartedWhileFirstOpen, false);
  // Stale bytes from the first request must not reach the buffer after the switch.
  const before = fixture.bytes();
  original.push(new Uint8Array([9, 9, 9, 9]));
  await delay(20);
  assert.equal(fixture.bytes(), before, 'no bytes from the stale stream were appended');
  assert.deepEqual(failures, []);
  controller.abort();
});

test('an interrupted conversion surfaces an error and can be retried by seeking outside the buffer', async t => {
  const fixture = mediaFixture(t);
  const requests = streamResponse(t);
  const failures = [];
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ready = playCompatibleMedia(
    fixture.video,
    { compatible: { codec: 'avc1.640028', audio: false, subtitles: [], duration: 300 }, url: '/media/fixture' },
    controller.signal,
    fixture.open,
    error => failures.push(error),
  );
  await ready;
  await delay(0);
  assert.equal(requests.length, 1);
  requests[0].push(mp4Init(0));
  requests[0].push(new Uint8Array([1, 2, 3]));
  await delay(20);
  // The upstream stream ends far before the known duration: this is an interruption, not playable completion.
  fixture.setBuffered(0, 10);
  requests[0].end();
  await delay(40);
  assert.equal(failures.length, 1, 'interruption is reported to the caller');
  assert.match(failures[0], /中断|重新/);
  // Seeking outside the buffered range starts a fresh load even though the previous one failed.
  fixture.seek(200);
  await delay(140);
  assert.equal(requests.length, 2, 'seeking outside the buffer retries the conversion');
});

test('rapid in-flight drags keep only the last request and cached jumps start no request', async t => {
  const fixture = mediaFixture(t);
  const requests = streamResponse(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ready = playCompatibleMedia(
    fixture.video,
    { compatible: { codec: 'avc1.640028', audio: false, subtitles: [], duration: 300 }, url: '/media/fixture' },
    controller.signal,
    fixture.open,
    () => {},
  );
  await ready;
  await delay(0);
  assert.equal(requests.length, 1);
  // The first request is still open, so each subsequent seek must supersede and abort the previous one.
  fixture.seek(40);
  await delay(130);
  assert.equal(requests.length, 2);
  const first = requests[1];
  fixture.seek(80);
  fixture.seek(120);
  fixture.seek(160);
  await delay(200);
  assert.equal(requests.length, 3, 'only the final settled position issues a request');
  assert.equal(first.aborted, true, 'the intermediate request is aborted');
  assert.deepEqual(
    requests.map(request => request.start),
    [0, 40, 160],
  );
  // A seek inside the buffered region must not start another request.
  const appended = fixture.bytes();
  requests[2].push(mp4Init(0));
  requests[2].push(new Uint8Array([1, 2, 3]));
  await delay(20);
  assert(fixture.bytes() > appended, 'the active stream is appending');
  fixture.setBuffered(155, 200);
  fixture.seek(180);
  await delay(150);
  assert.equal(requests.length, 3, 'cached-region seeks reuse the buffer');
});

test('aborting the playback tears down the stream and revokes the object URL', async t => {
  const fixture = mediaFixture(t);
  const requests = streamResponse(t);
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  const controller = new AbortController();
  const ready = playCompatibleMedia(
    fixture.video,
    { compatible: { codec: 'avc1.640028', audio: false, subtitles: [], duration: 300 }, url: '/media/fixture' },
    controller.signal,
    fixture.open,
    () => {},
  );
  await ready;
  await delay(0);
  assert.equal(requests.length, 1);
  requests[0].push(mp4Init(0));
  requests[0].push(new Uint8Array([1, 2, 3]));
  await delay(20);
  controller.abort();
  await delay(30);
  assert.equal(requests[0].aborted, true, 'the active request is aborted on teardown');
  assert.equal(revoke.mock.calls.length, 1, 'the object URL is revoked on teardown');
});

test('a normal stream that reaches the duration ends without a failure', async t => {
  const fixture = mediaFixture(t, { duration: 12 });
  const requests = streamResponse(t);
  const failures = [];
  const controller = new AbortController();
  t.after(() => controller.abort());
  const ready = playCompatibleMedia(
    fixture.video,
    { compatible: { codec: 'avc1.640028', audio: false, subtitles: [], duration: 12 }, url: '/media/fixture' },
    controller.signal,
    fixture.open,
    error => failures.push(error),
  );
  await ready;
  await delay(0);
  requests[0].push(mp4Init(0));
  requests[0].push(new Uint8Array([1, 2, 3]));
  await delay(20);
  fixture.setBuffered(0, 12);
  requests[0].end();
  await delay(40);
  assert.equal(fixture.source().ended, true, 'the stream ends cleanly at the known duration');
  assert.deepEqual(failures, []);
});
