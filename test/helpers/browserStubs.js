// Minimal browser-environment stubs so Player/Clip/Loader can run under Node
// without a real AudioContext, document or network. Everything here is
// deterministic and advances only through explicit method calls.

class FakeGainNode {
  constructor(context) {
    this.context = context;
    this.gain = { value: 1, setValueAtTime: () => {} };
    this.connections = [];
  }

  connect(destination) {
    this.connections.push(destination);
    return destination;
  }

  disconnect() {
    this.connections = [];
  }
}

class FakeBufferSource {
  constructor() {
    this.loop = false;
    this.connectedGain = null;
    this.startedAt = null;
    this.stopped = false;
  }

  connect(gain) {
    this.connectedGain = gain;
  }

  disconnect() {}

  start(when = 0) {
    this.startedAt = when;
  }

  stop() {
    this.stopped = true;
  }
}

class FakeAudioBuffer {
  constructor(numberOfChannels, length, sampleRate) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this._channels = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length)
    );
  }

  getChannelData(channel) {
    return this._channels[channel];
  }
}

export class FakeAudioContext {
  constructor() {
    this.currentTime = 0;
    this.destination = { name: 'destination' };
    this.state = 'running';
    this.decoded = [];
  }

  createGain() {
    return new FakeGainNode(this);
  }

  createBufferSource() {
    return new FakeBufferSource();
  }

  createBuffer(numberOfChannels, length, sampleRate) {
    return new FakeAudioBuffer(numberOfChannels, length, sampleRate);
  }

  resume() {
    this.state = 'running';
    return Promise.resolve();
  }

  // Asynchronous stand-in for decodeAudioData, matching the browser contract
  // that the success callback always runs on a later turn (never synchronously
  // inside the call), which Clip's playback state machine relies on.
  decodeAudioData(buffer, successCallback) {
    const bufferLength = buffer && buffer.byteLength != null ? buffer.byteLength : 0;
    const decoded = new FakeAudioBuffer(
      1,
      Math.max(1, Math.floor(bufferLength / 4)),
      44100
    );
    this.decoded.push(decoded);
    setTimeout(() => {
      if (successCallback) successCallback(decoded);
    }, 0);
  }
}

export function installBrowserStubs() {
  const previous = {
    window: global.window,
    document: global.document,
    AudioContext: global.AudioContext,
    webkitAudioContext: global.webkitAudioContext,
    requestAnimationFrame: global.requestAnimationFrame,
    cancelAnimationFrame: global.cancelAnimationFrame,
    URL: global.URL,
    Blob: global.Blob,
    MediaSource: global.MediaSource,
    __DEV__: global.__DEV__,
  };

  global.__DEV__ = false;
  global.window = global;
  global.AudioContext = FakeAudioContext;
  global.webkitAudioContext = FakeAudioContext;

  // requestAnimationFrame is driven manually in tests through the returned
  // handle; a no-op default keeps Clip#frame() loops from spinning forever.
  let rafId = 0;
  const rafQueue = [];
  global.requestAnimationFrame = (cb) => {
    const id = (rafId += 1);
    rafQueue.push({ id, cb });
    return id;
  };
  global.cancelAnimationFrame = (id) => {
    const index = rafQueue.findIndex((entry) => entry.id === id);
    if (index >= 0) rafQueue.splice(index, 1);
  };
  global.flushAnimationFrames = () => {
    const pending = rafQueue.splice(0, rafQueue.length);
    pending.forEach((entry) => entry.cb());
  };

  global.URL = {
    createObjectURL: () => 'blob:fake-object-url',
    revokeObjectURL: () => {},
  };
  global.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts;
      this.options = options;
    }
  };
  // Absent on purpose: canUseMediaSource()/useMediaSource() must see no MSE
  // support so the AudioContext playback path is exercised.
  global.MediaSource = undefined;

  global.document = {
    createElement: () => ({
      addEventListener: () => {},
      appendChild: () => {},
      removeEventListener: () => {},
    }),
    querySelector: () => null,
    body: { appendChild: () => {} },
  };

  return function restore() {
    global.window = previous.window;
    global.document = previous.document;
    global.AudioContext = previous.AudioContext;
    global.webkitAudioContext = previous.webkitAudioContext;
    global.requestAnimationFrame = previous.requestAnimationFrame;
    global.cancelAnimationFrame = previous.cancelAnimationFrame;
    global.URL = previous.URL;
    global.Blob = previous.Blob;
    global.MediaSource = previous.MediaSource;
    global.__DEV__ = previous.__DEV__;
    delete global.flushAnimationFrames;
  };
}
