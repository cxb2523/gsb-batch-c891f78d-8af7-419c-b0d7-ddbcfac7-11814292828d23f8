// Thin wrappers around the real timer functions that record every handle so
// tests can assert a clip/player cancelled its timers on handoff. Time still
// elapses in real time; this only adds observability, it does not fake the
// clock, so playback/buffering promise chains behave exactly as in production.
export class TimerSpy {
  constructor() {
    this.activeTimeouts = new Set();
    this.clearedTimeouts = [];
    this.activeIntervals = new Set();
    this.clearedIntervals = [];
    this._nextId = 1;
    this._originalSetTimeout = global.setTimeout;
    this._originalClearTimeout = global.clearTimeout;
    this._originalSetInterval = global.setInterval;
    this._originalClearInterval = global.clearInterval;
  }

  install() {
    global.setTimeout = (fn, delay, ...args) => {
      const id = this._nextId++;
      this.activeTimeouts.add(id);
      const handle = this._originalSetTimeout(() => {
        this.activeTimeouts.delete(id);
        fn(...args);
      }, delay);
      this._handles = this._handles || new Map();
      this._handles.set(id, handle);
      return id;
    };

    global.clearTimeout = (id) => {
      if (id == null) return;
      if (this.activeTimeouts.has(id)) {
        this.activeTimeouts.delete(id);
        this.clearedTimeouts.push(id);
      }
      const handle = this._handles && this._handles.get(id);
      if (handle) this._originalClearTimeout(handle);
    };

    global.setInterval = (fn, delay, ...args) => {
      const id = this._nextId++;
      this.activeIntervals.add(id);
      const handle = this._originalSetInterval(fn, delay, ...args);
      this._intervalHandles = this._intervalHandles || new Map();
      this._intervalHandles.set(id, handle);
      return id;
    };

    global.clearInterval = (id) => {
      if (id == null) return;
      if (this.activeIntervals.has(id)) {
        this.activeIntervals.delete(id);
        this.clearedIntervals.push(id);
      }
      const handle = this._intervalHandles && this._intervalHandles.get(id);
      if (handle) this._originalClearInterval(handle);
    };
  }

  restore() {
    global.setTimeout = this._originalSetTimeout;
    global.clearTimeout = this._originalClearTimeout;
    global.setInterval = this._originalSetInterval;
    global.clearInterval = this._originalClearInterval;
    this.activeTimeouts.clear();
    this.activeIntervals.clear();
  }

  get pendingTimeoutCount() {
    return this.activeTimeouts.size;
  }

  get pendingIntervalCount() {
    return this.activeIntervals.size;
  }
}
