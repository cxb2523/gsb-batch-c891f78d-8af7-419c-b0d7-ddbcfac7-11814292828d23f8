import assert from 'assert';
import Loader from '../src/Loader';
import ClipState, { CHUNK_SIZE } from '../src/ClipState';
import { FakeNetwork, createFakeChunk } from './helpers/FakeNetwork';
import { installBrowserStubs } from './helpers/browserStubs';

const EIGHT_CHUNKS = CHUNK_SIZE * 8;
const FULL_CHUNK_SIZE = CHUNK_SIZE + 1;

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Loader', () => {
  let restore;

  before(() => {
    restore = installBrowserStubs();
  });

  after(() => {
    restore();
  });

  let network;
  let clipState;
  let loader;

  beforeEach(() => {
    network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    clipState = new ClipState(EIGHT_CHUNKS, 0, 1);
    loader = new Loader(
      CHUNK_SIZE,
      'https://example.com/song.mp3',
      clipState,
      {},
      {
        fetchJobFactory: network.factory,
      }
    );
  });

  it('requests the first batch of chunks when buffering starts', () => {
    loader.buffer();
    assert.deepEqual(
      network.pendingChunkIndices.sort((a, b) => a - b),
      [0, 1]
    );
  });

  it('writes delivered chunks into the shared ClipState', async () => {
    loader.buffer();
    network.flush();
    await nextTick();

    assert.ok(clipState.isChunkReady(0));
    assert.ok(clipState.isChunkReady(1));
    assert.equal(loader.averageChunkDuration, 1);
  });

  it('cancel() aborts every in-flight request and clears the job registry', async () => {
    loader.buffer();
    const jobs = network.pendingJobs.slice();
    assert.equal(jobs.length, 2);

    loader.cancel();

    assert.equal(network.pendingJobs.length, 0);
    assert.deepEqual(Object.keys(loader._jobs), []);
    jobs.forEach((job) => assert.equal(job.cancelled, true));
    assert.equal(loader._cancelled, true);
  });

  it('a chunk resolving after cancel() is not written back into the state', async () => {
    loader.buffer();
    const staleJob = network.pendingJobs.find((job) => job.chunkIndex === 0);

    loader.cancel();
    // Simulate the network/decoding returning after the abort.
    staleJob._deliver(createFakeChunk(0, FULL_CHUNK_SIZE));
    await nextTick();

    assert.ok(!clipState.isChunkReady(0), 'stale chunk must not reach ClipState');
  });

  it('restart() cancels in-flight requests and fetches from the new position', async () => {
    loader.buffer();
    network.flushIndices([0, 1]);
    await nextTick();
    assert.ok(clipState.isChunkReady(0));

    const generationBefore = loader._generation;
    loader.restart(4);

    assert.ok(loader._generation > generationBefore);
    assert.equal(loader._cancelled, false);
    assert.deepEqual(
      network.pendingChunkIndices.sort((a, b) => a - b),
      [4, 5]
    );

    // Already cached chunks survive the restart; only missing chunks are fetched.
    assert.ok(clipState.isChunkReady(0));
  });

  it('a request from before a restart cannot overwrite the new position state', async () => {
    loader.buffer();
    const staleJob = network.pendingJobs.find((job) => job.chunkIndex === 1);

    loader.restart(3);
    await nextTick();
    // Late delivery of the old, pre-restart chunk.
    staleJob._deliver(createFakeChunk(1, FULL_CHUNK_SIZE));
    await nextTick();

    assert.ok(!clipState.isChunkReady(1), 'pre-restart chunk must be discarded');
    // New generation requests still land normally.
    network.flushIndices([3, 4]);
    await nextTick();
    assert.ok(clipState.isChunkReady(3));
    assert.ok(clipState.isChunkReady(4));
  });

  it('buffer() after a full load would no-op, but restart() always re-arms', async () => {
    // A small file that completes in one greedy batch.
    const smallState = new ClipState(CHUNK_SIZE * 2, 0, 1);
    const smallNetwork = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const smallLoader = new Loader(
      CHUNK_SIZE,
      'https://example.com/short.mp3',
      smallState,
      {},
      { fetchJobFactory: smallNetwork.factory }
    );

    const loadPromise = smallLoader.buffer();
    smallNetwork.flush();
    await loadPromise;
    assert.equal(smallLoader.loaded, true);

    // Calling buffer again does nothing...
    smallLoader.buffer();
    assert.equal(smallNetwork.pendingJobs.length, 0);

    // Discard the cached tail chunk to simulate an extended allowed end, then
    // restart: fresh requests must be created for the missing chunk.
    delete smallState.chunks[1];
    smallLoader.restart(1);
    assert.deepEqual(smallNetwork.pendingChunkIndices, [1]);
  });

  it('preloading uses a one-shot cursor and fires canPlayThrough', async () => {
    const preloadState = new ClipState(CHUNK_SIZE * 8, 0, 1);
    const preloadNetwork = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const preloadLoader = new Loader(
      CHUNK_SIZE,
      'https://example.com/preload.mp3',
      preloadState,
      {},
      { fetchJobFactory: preloadNetwork.factory }
    );

    let canPlayThroughFired = false;
    preloadLoader.on('canPlayThrough', () => {
      canPlayThroughFired = true;
    });

    const preloadPromise = preloadLoader.buffer(true, 0);
    // PRELOAD_BATCH_SIZE is 4.
    assert.equal(preloadNetwork.pendingJobs.length, 4);
    preloadNetwork.flush();
    await preloadPromise;

    assert.equal(canPlayThroughFired, true);
    // After one batch the cursor is exhausted.
    await nextTick();
    assert.equal(preloadNetwork.pendingJobs.length, 0);
  });

  it('errors from stale generations do not fire loaderror', async () => {
    let errors = 0;
    loader.on('loaderror', () => {
      errors += 1;
    });
    loader.buffer();
    const staleJob = network.pendingJobs[0];

    loader.restart(2);
    staleJob._fail(new Error('boom'));
    await nextTick();

    assert.equal(errors, 0);
  });
});
