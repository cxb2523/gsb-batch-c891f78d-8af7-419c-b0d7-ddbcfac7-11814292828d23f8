import Chunk from '../../src/Chunk';

// A controllable stand-in for FetchJob. Nothing touches the network: every
// job waits until the owning FakeNetwork explicitly resolves it, or until
// cancel() is called. Tests can therefore assert which requests were in
// flight at a handoff and make a stale request resolve *after* cancellation
// to prove its chunk is discarded.
export class FakeFetchJob {
  constructor(url, createChunk, chunkIndex, start, end, network) {
    this._url = url;
    this._createChunk = createChunk;
    this.chunkIndex = chunkIndex;
    this.start = start;
    this.end = end;
    this._network = network;
    this.cancelled = false;
    this.started = false;
    this._resolve = null;
    this._reject = null;
    this._promise = new Promise((resolve, reject) => {
      this._resolve = resolve;
      this._reject = reject;
    });
  }

  fetch() {
    if (this.cancelled) return Promise.resolve(null);
    this.started = true;
    this._network._register(this);
    return this._promise;
  }

  // Test/network helper: deliver a locally-constructed chunk for this job.
  _deliver(chunk) {
    if (this.cancelled) return;
    this._network._complete(this);
    this._resolve(chunk);
  }

  _fail(error) {
    if (this.cancelled) return;
    this._network._complete(this);
    this._reject(error);
  }

  cancel() {
    this.cancelled = true;
    this._network._unregister(this);
    // Mirrors the real FetchJob: once aborted, fetch() resolves to null.
    this._resolve(null);
  }
}

// Builds a plain Chunk with deterministic duration. The Loader's own
// createChunk/MP3 decoding is bypassed by supplying these through the fetch
// job factory, so tests never depend on real audio data or decoding.
export const createFakeChunk = (index, size) =>
  new Chunk({
    index,
    raw: new Uint8Array(size),
    duration: 1,
  });

// Shared, manually-pumped network. A factory bound to an instance can be
// handed to Loader/Clip/Player via the fetchJobFactory option.
export class FakeNetwork {
  constructor({ chunkSize = 64 * 1024 + 1 } = {}) {
    this._chunkSize = chunkSize;
    this.pendingJobs = [];
    this.cancelledJobs = [];
    this.completedJobs = [];
    this.createdJobs = [];
  }

  factory = (url, createChunk, chunkIndex, start, end) => {
    const job = new FakeFetchJob(url, createChunk, chunkIndex, start, end, this);
    this.createdJobs.push(job);
    return job;
  };

  _register(job) {
    this.pendingJobs.push(job);
  }

  _unregister(job) {
    const index = this.pendingJobs.indexOf(job);
    if (index >= 0) this.pendingJobs.splice(index, 1);
    this.cancelledJobs.push(job);
  }

  _complete(job) {
    const index = this.pendingJobs.indexOf(job);
    if (index >= 0) this.pendingJobs.splice(index, 1);
    this.completedJobs.push(job);
  }

  get pendingChunkIndices() {
    return this.pendingJobs.map((job) => job.chunkIndex);
  }

  get cancelledChunkIndices() {
    return this.cancelledJobs.map((job) => job.chunkIndex);
  }

  get hasPendingJobs() {
    return this.pendingJobs.length > 0;
  }

  // Resolve every currently pending job with a matching fake chunk.
  flush() {
    const jobs = this.pendingJobs.slice();
    jobs.forEach((job) => job._deliver(createFakeChunk(job.chunkIndex, this._chunkSize)));
    return jobs;
  }

  // Resolve only the jobs for the given chunk indices.
  flushIndices(indices) {
    const wanted = new Set(indices);
    const jobs = this.pendingJobs.filter((job) => wanted.has(job.chunkIndex));
    jobs.forEach((job) => job._deliver(createFakeChunk(job.chunkIndex, this._chunkSize)));
    return jobs;
  }

  // Deliver a specific job, optionally with a caller-built chunk.
  deliver(job, chunk) {
    job._deliver(chunk || createFakeChunk(job.chunkIndex, this._chunkSize));
  }

  fail(job, error) {
    job._fail(error || new Error('FakeNetwork failure'));
  }
}
