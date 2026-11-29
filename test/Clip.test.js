import assert from 'assert';
import Clip from '../src/Clip';
import { CHUNK_SIZE } from '../src/ClipState';
import { FakeNetwork, createFakeChunk } from './helpers/FakeNetwork';
import { installBrowserStubs } from './helpers/browserStubs';
import { TimerSpy } from './helpers/TimerSpy';

const EIGHT_CHUNKS = CHUNK_SIZE * 8;
const FULL_CHUNK_SIZE = CHUNK_SIZE + 1;
// Matches Loader's LOAD_BATCH_SIZE * DELAY_BETWEEN_FETCHES pause between
// greedy fetch batches.
const BATCH_PAUSE = 800;

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Flush whatever is pending now, then let the loader's inter-batch sleep
// elapse so subsequent batches are scheduled. `batches` bounds the work.
const flushBatches = async (network, batches) => {
  for (let i = 0; i < batches; i += 1) {
    network.flush();
    await nextTick();
    await wait(BATCH_PAUSE + 20);
  }
};

const buildClip = (network, options = {}) =>
  new Clip({
    url: 'https://example.com/clip.mp3',
    fileSize: EIGHT_CHUNKS,
    initialPosition: 0,
    lastAllowedPosition: 1,
    silenceChunks: [createFakeChunk(0, FULL_CHUNK_SIZE)],
    volume: 1,
    osName: 'windows',
    browserName: 'chrome',
    useMediaSource: false,
    fetchJobFactory: network.factory,
    ...options,
  });

describe('Clip', function () {
  this.timeout(10000);

  let restore;
  let timers;
  const liveClips = [];

  before(() => {
    restore = installBrowserStubs();
  });

  after(() => {
    restore();
  });

  beforeEach(() => {
    timers = new TimerSpy();
    timers.install();
  });

  // Every test must tear its clip down: an active playback tick reschedules
  // itself on real timers and would otherwise keep the process alive.
  afterEach(() => {
    liveClips.splice(0).forEach((clip) => {
      if (!clip.disposed) clip.dispose();
    });
    timers.restore();
  });

  const track = (clip) => {
    liveClips.push(clip);
    return clip;
  };

  it('starts buffering through its loader with locally constructed chunks', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.play();
    await nextTick();

    assert.ok(network.pendingJobs.length > 0, 'expected in-flight chunk requests');
    network.flush();
    await nextTick();

    assert.equal(clip._clipState.isChunkReady(0), true);
  });

  it('stop() cancels in-flight requests and clears the playback timers', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.play();
    await wait(150); // let the playback loop schedule at least one tick
    assert.ok(network.pendingJobs.length > 0);

    clip.stop();

    assert.ok(
      timers.clearedTimeouts.length > 0,
      'the playback tick timer must be cleared on stop'
    );
    assert.equal(network.pendingJobs.length, 0);
    network.cancelledJobs.forEach((job) => assert.equal(job.cancelled, true));
  });

  it('dispose() cancels requests, clears timers, resets state and stops emitting', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.play();
    await nextTick();

    let disposeSeen = 0;
    clip.on('dispose', () => {
      disposeSeen += 1;
    });
    let loadProgressAfterDispose = 0;
    clip.on('loadprogress', () => {
      loadProgressAfterDispose += 1;
    });

    clip.dispose();

    assert.equal(clip.disposed, true);
    assert.equal(disposeSeen, 1);
    assert.deepEqual(clip._clipState.chunks, []);
    assert.equal(network.pendingJobs.length, 0);

    // Listeners are removed after the dispose event: nothing fires afterwards.
    clip._fire('loadprogress', {});
    assert.equal(loadProgressAfterDispose, 0);
  });

  it('refuses to play or buffer after being disposed', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.dispose();

    await assert.rejects(() => clip.play(), /disposed/);
    await assert.rejects(() => clip.buffer(), /disposed/);
    await assert.rejects(() => clip.preBuffer(), /disposed/);
  });

  it('setCurrentPosition restarts the loader at the new chunk position', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.play();
    network.flush();
    await nextTick();

    // Seek far enough forward to be a non-adjacent manual move.
    clip.setCurrentPosition(0.5, 1);
    await nextTick();

    assert.equal(clip._initialChunk, 4);
    assert.equal(clip._clipState.chunkIndex, 4);
    assert.deepEqual(
      network.pendingChunkIndices.sort((a, b) => a - b),
      [4, 5]
    );
  });

  it('seeking re-arms buffering even for an adjacent move', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.play();
    network.flush();
    await nextTick();
    // Let the first greedy batch fully load.
    await flushBatches(network, 3);

    // Stop the playback loop so its tick cannot move the playhead before the
    // seek; setCurrentPosition restarts both playback and the loader.
    clip.stop();
    clip._clipState.chunkIndex = 3;
    clip._initialChunk = 3;
    const manualEvents = [];
    clip._clipState.on('chunkIndexManuallyChanged', (i) => manualEvents.push(i));

    // Seek forward by exactly one chunk (3 -> 4). 0.5 maps exactly to chunk
    // index 4 for an 8-chunk file, avoiding float rounding in the position
    // math. This is an adjacent (diff===1) change that must not emit the
    // ClipState manual-change event.
    clip.setCurrentPosition(0.5, 1);

    assert.equal(clip._initialChunk, 4);
    assert.deepEqual(manualEvents, [], 'an adjacent move must not fire the manual event');
    // The loader must still have been restarted explicitly by the clip, even
    // though no manual-change event was emitted.
    assert.equal(clip._loader.loaded, false);
    await nextTick();
  });

  it('extending the allowed end after finish reopens and restarts buffering', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    // Allow only the first half, then drive the playhead to the finish line.
    const clip = track(buildClip(network, { lastAllowedPosition: 0.5 }));
    clip.play();
    network.flush();
    await nextTick();
    clip._clipState.chunkIndex = 4;
    assert.equal(clip._clipState.chunksBufferingFinished, true);

    clip.setCurrentPosition(0.4, 0.9);
    await nextTick();

    assert.equal(clip._clipState.chunksBufferingFinished, false);
    assert.equal(clip._clipState.lastAllowedChunkIndex, 7);
    assert.ok(network.pendingJobs.length > 0, 'buffering should resume');
  });

  it('a chunk fetched before a seek cannot be written into the post-seek state', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    const clip = track(buildClip(network));
    clip.play();
    await nextTick();

    const staleJob = network.pendingJobs.find((job) => job.chunkIndex === 1);
    clip.setCurrentPosition(0.5, 1);
    await nextTick();

    // Late resolution of the pre-seek request.
    staleJob._deliver(createFakeChunk(1, FULL_CHUNK_SIZE));
    await nextTick();
    assert.equal(Boolean(clip._clipState.chunks[1]), false);

    // New generation requests land as expected.
    network.flushIndices([4, 5]);
    await nextTick();
    assert.equal(clip._clipState.isChunkReady(4), true);
  });

  it('cancels the metadata-only loader when disposed mid-file preload', async () => {
    const network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    // initialPosition without metadata triggers the initial-chunk loader.
    const clip = track(buildClip(network, { initialPosition: 0.5 }));
    await nextTick();
    assert.ok(clip._initialChunkLoader);
    assert.ok(network.pendingJobs.length > 0);

    clip.dispose();
    assert.equal(network.pendingJobs.length, 0);
    assert.equal(clip._initialChunkLoader._cancelled, true);
  });
});
