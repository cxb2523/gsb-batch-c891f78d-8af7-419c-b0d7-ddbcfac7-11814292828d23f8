import assert from 'assert';
import Player from '../src/Player';
import { CHUNK_SIZE } from '../src/ClipState';
import { FakeNetwork, createFakeChunk } from './helpers/FakeNetwork';
import { installBrowserStubs } from './helpers/browserStubs';
import { TimerSpy } from './helpers/TimerSpy';

const EIGHT_CHUNKS = CHUNK_SIZE * 8;
const FULL_CHUNK_SIZE = CHUNK_SIZE + 1;

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

const noopCallbacks = () => ({
  onError: () => {},
  onNextTrack: () => {},
  onPlaybackEnded: () => {},
  onPlaybackProgress: () => {},
  onPreviousTrack: () => {},
  onTrackChanged: () => {},
  onReady: () => {},
  onVolumeChanged: () => {},
});

const track = (url, overrides = {}) => ({
  url,
  fileSize: EIGHT_CHUNKS,
  initialPosition: 0,
  lastAllowedPosition: 1,
  ...overrides,
});

describe('Player', function () {
  this.timeout(10000);

  let restore;
  let timers;

  before(() => {
    restore = installBrowserStubs();
  });

  after(() => {
    restore();
  });

  let network;

  const buildPlayer = () => {
    const player = new Player({
      ...noopCallbacks(),
      browserName: 'chrome',
      osName: 'windows',
      volume: 1,
      fetchJobFactory: network.factory,
    });
    // Provide the silence chunk the playback loop falls back to while a real
    // chunk has not been buffered yet. The player uses a 64*64-byte silence
    // chunk size.
    player.silenceClipState.chunks[0] = createFakeChunk(0, 64 * 64 + 1);
    player.ready = true; // bypass the faked silence-loader readiness event
    return player;
  };

  beforeEach(() => {
    network = new FakeNetwork({ chunkSize: FULL_CHUNK_SIZE });
    timers = new TimerSpy();
    timers.install();
  });

  afterEach(() => {
    timers.restore();
  });

  it('switching tracks disposes the replaced clip and removes it from the cache', async () => {
    const player = buildPlayer();
    const first = track('https://example.com/a.mp3');
    const second = track('https://example.com/b.mp3');

    await player.playTrack(first);
    await nextTick();
    const firstClip = player.clips[first.url];
    assert.ok(firstClip);

    await player.playTrack(second);
    await nextTick();

    assert.equal(firstClip.disposed, true);
    assert.equal(player.clips[first.url], undefined);
    assert.ok(player.clips[second.url]);
    assert.notStrictEqual(player.clips[second.url], firstClip);
    // The replaced clip's in-flight requests were cancelled.
    assert.ok(network.cancelledJobs.length > 0);
  });

  it('replaying the same URL after dispose creates a fresh clip, not the dead one', async () => {
    const player = buildPlayer();
    const t = track('https://example.com/repeat.mp3');

    await player.playTrack(t);
    const original = player.clips[t.url];

    player.stopAll();
    assert.equal(original.disposed, true);
    assert.equal(player.clips[t.url], undefined);

    await player.playTrack(t);
    const replacement = player.clips[t.url];
    assert.ok(replacement);
    assert.notStrictEqual(replacement, original);
    assert.equal(replacement.disposed, false);
  });

  it('preloading the next track does not cancel the current track’s buffering', async () => {
    const player = buildPlayer();
    const current = track('https://example.com/current.mp3');
    const next = track('https://example.com/next.mp3');

    await player.playTrack(current);
    await nextTick();
    const currentClip = player.clips[current.url];
    const currentClipLoaderGen = currentClip._loader._generation;

    player.playNext(next);
    await nextTick();

    // Current clip is untouched: same instance, loader never cancelled.
    assert.strictEqual(player.clips[current.url], currentClip);
    assert.equal(currentClip.disposed, false);
    assert.equal(currentClip._loader._cancelled, false);
    assert.equal(currentClip._loader._generation, currentClipLoaderGen);

    // A separate, preloaded clip exists for the next track.
    const preloaded = player.clips[next.url];
    assert.ok(preloaded);
    assert.notStrictEqual(preloaded, currentClip);
    assert.equal(
      preloaded._preBuffered === true || preloaded._preBuffering === true,
      true
    );
  });

  it('refuses to preload (and dispose) the currently playing URL', async () => {
    const player = buildPlayer();
    const current = track('https://example.com/same.mp3');
    await player.playTrack(current);
    const clip = player.clips[current.url];

    player.playNext(track('https://example.com/same.mp3'));

    assert.strictEqual(player.clips[current.url], clip);
    assert.equal(clip.disposed, false);
  });

  it('takes over the preloaded next track smoothly when the current one ends', async () => {
    const player = buildPlayer();
    const current = track('https://example.com/c.mp3');
    const next = track('https://example.com/n.mp3');

    await player.playTrack(current);
    await nextTick();
    player.playNext(next);
    await nextTick();

    const preloadedClip = player.clips[next.url];
    assert.ok(preloadedClip);

    // Simulate the current clip reaching its end.
    const currentClip = player.clips[current.url];
    currentClip.playbackEnded();
    await nextTick();

    // The preloaded instance is now the playing one (no rebuild).
    assert.strictEqual(player.currentlyPlaying.clip, preloadedClip);
    assert.equal(preloadedClip.disposed, false);
    assert.equal(player.clips[current.url], undefined);
  });

  it('setPlaybackPosition seeks within the live clip and keeps it cached', async () => {
    const player = buildPlayer();
    const t = track('https://example.com/seek.mp3');
    await player.playTrack(t);
    await nextTick();
    const clip = player.clips[t.url];

    player.setPlaybackPosition(0.5, 1);
    await nextTick();

    assert.strictEqual(player.clips[t.url], clip);
    assert.equal(clip._initialChunk, 4);
    assert.equal(clip._clipState.chunkIndex, 4);
  });

  it('extending the allowed end via setPlaybackPosition reopens finished buffering', async () => {
    const player = buildPlayer();
    const t = track('https://example.com/extend.mp3', { lastAllowedPosition: 0.5 });
    await player.playTrack(t);
    await nextTick();
    const clip = player.clips[t.url];

    // Drive to the allowed finish line.
    clip._clipState.chunkIndex = 4;
    assert.equal(clip._clipState.chunksBufferingFinished, true);

    player.setPlaybackPosition(0.4, 0.9);
    await nextTick();

    assert.equal(clip._clipState.chunksBufferingFinished, false);
    assert.equal(clip._clipState.lastAllowedChunkIndex, 7);
  });

  it('stopAll/reset dispose every clip including a preloaded next track', async () => {
    const player = buildPlayer();
    const current = track('https://example.com/x.mp3');
    const next = track('https://example.com/y.mp3');

    await player.playTrack(current);
    player.playNext(next);
    await nextTick();

    const clips = Object.values(player.clips);
    player.reset();

    assert.equal(Object.keys(player.clips).length, 0);
    assert.equal(player.currentlyPlaying, null);
    clips.forEach((clip) => assert.equal(clip.disposed, true));
  });
});
