import assert from 'assert';
import ClipState, { CHUNK_SIZE } from '../src/ClipState';

// Pick a file size that yields a deterministic number of chunks.
const TEN_CHUNKS = CHUNK_SIZE * 10;

describe('ClipState', () => {
  it('starts at the chunk derived from the initial position', () => {
    const state = new ClipState(TEN_CHUNKS, 0.25, 1);
    assert.equal(state.chunkIndex, 2);
    assert.equal(state.totalChunksCount, 10);
  });

  it('marks buffering finished when the playhead reaches the allowed end', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 0.5);
    assert.equal(state.lastAllowedChunkIndex, 5);
    assert.equal(state.chunksBufferingFinished, false);

    state.chunkIndex = 5;
    assert.equal(state.chunksBufferingFinished, true);
  });

  it('emits chunkIndexManuallyChanged only for non-adjacent moves', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 1);
    const manualMoves = [];
    state.on('chunkIndexManuallyChanged', (index) => manualMoves.push(index));

    state.chunkIndex = 1; // adjacent playback advance
    state.chunkIndex = 5; // manual seek
    state.chunkIndex = 6; // adjacent again

    assert.deepEqual(manualMoves, [5]);
  });

  it('reopens a finished buffer when the allowed end is extended', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 0.5);
    state.chunkIndex = 5;
    assert.equal(state.chunksBufferingFinished, true);

    // Extend the allowed end past the previous finish line.
    state.lastAllowedChunkIndex = 0.9;
    assert.equal(state.lastAllowedChunkIndex, 9);
    assert.equal(state.chunksBufferingFinished, false);
  });

  it('keeps buffering finished when the allowed end only shrinks', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 0.5);
    state.chunkIndex = 5;

    // Shrinking the allowed end never reopens buffering.
    state.lastAllowedChunkIndex = 0.3;
    assert.equal(state.lastAllowedChunkIndex, 3);
    assert.equal(state.chunksBufferingFinished, true);
  });

  it('reopening requires the new end to be strictly greater than the old one', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 0.5);
    state.chunkIndex = 5;

    // Same end: nothing to reopen.
    state.lastAllowedChunkIndex = 0.5;
    assert.equal(state.chunksBufferingFinished, true);

    // Any index at or past the playhead still reads as finished until a
    // strictly greater allowed end (with room before the last chunk) arrives.
    state.lastAllowedChunkIndex = 0.6;
    assert.equal(state.lastAllowedChunkIndex, 6);
    assert.equal(state.chunksBufferingFinished, false);
  });

  it('#seekTo repositions the playhead and recomputes the finished flag', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 0.5);
    state.chunkIndex = 5;
    assert.equal(state.chunksBufferingFinished, true);

    // Drag back inside the track while keeping the same allowed end.
    state.seekTo(0.2, 0.5);
    assert.equal(state.chunkIndex, 2);
    assert.equal(state.chunksBufferingFinished, false);
  });

  it('#seekTo with an extended allowed end leaves buffering open', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 0.5);
    state.chunkIndex = 5;

    state.seekTo(0.4, 0.9);
    assert.equal(state.chunkIndex, 4);
    assert.equal(state.lastAllowedChunkIndex, 9);
    assert.equal(state.chunksBufferingFinished, false);
  });

  it('#reset drops every cached chunk and clears the finished flag', () => {
    const state = new ClipState(TEN_CHUNKS, 0, 1);
    state.chunks[0] = { index: 0, duration: 1 };
    state.chunkIndex = 9;
    assert.equal(state.chunksBufferingFinished, true);

    state.reset();
    assert.deepEqual(state.chunks, []);
    assert.equal(state.chunkIndex, 0);
    assert.equal(state.chunksBufferingFinished, false);
  });
});
