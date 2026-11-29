import CancellableSleep, { SLEEP_CANCELLED } from './utils/CancellableSleep';
import parseMetadata from './utils/parseMetadata';
import EventEmitter from './EventEmitter';
import { debug } from './utils/logger';
import getContext from './getContext';
import FetchJob from './FetchJob';
import { createChunk } from './Chunk';
import {
  FetchStrategy,
  createFetchCursor,
  LOAD_BATCH_SIZE,
  PRELOAD_BATCH_SIZE,
} from './FetchCursor';
import * as Bytes from './utils/bytes';
import useMediaSource from './utils/useMediaSource';
import DecodingError from './DecodingError';
import isFrameHeader from './utils/isFrameHeader';

const DELAY_BETWEEN_FETCHES = 400; // milliseconds

const defaultFetchJobFactory = (url, createChunk, chunkIndex, start, end) =>
  new FetchJob(url, createChunk, chunkIndex, start, end);

export default class Loader extends EventEmitter {
  constructor(chunkSize, url, clipState, audioMetadata = {}, options = {}) {
    super();
    this._chunkSize = chunkSize;
    this._url = url;
    this._fileSize = clipState.fileSize;
    this._chunks = clipState.chunks;
    this._clipState = clipState;
    this._referenceHeader = audioMetadata.referenceHeader;
    this.metadata = audioMetadata.metadata;
    this._loadStarted = false;
    this._canPlayThrough = false;
    this.context = getContext();
    this.buffered = 0;
    this._chunksDuration = 0;
    this._chunksCount = 0;
    this._jobs = {};
    this._sleep = null;
    this._fetchStrategy =
      clipState.fileSize > Bytes.megabytes(30)
        ? FetchStrategy.LAZY
        : FetchStrategy.GREEDY;
    this._cancelled = false;
    // Bumped every time the loader is cancelled or re-armed. Every async
    // continuation captures the current generation and refuses to touch the
    // loader state when it is stale, so a request started before a seek or
    // dispose can never write its chunk back into the new state.
    this._generation = 0;
    this._createFetchJob = options.fetchJobFactory || defaultFetchJobFactory;
  }

  get audioMetadata() {
    return {
      referenceHeader: this._referenceHeader,
      metadata: this.metadata,
    };
  }

  get averageChunkDuration() {
    return this._chunksCount > 0 ? this._chunksDuration / this._chunksCount : 0;
  }

  cancel() {
    this._cancelled = true;
    this._generation += 1;
    this._sleep && this._sleep.cancel();
    Object.keys(this._jobs).forEach((chunkIndex) => {
      this._jobs[chunkIndex].cancel();
      delete this._jobs[chunkIndex];
    });
    this._loadStarted = false;
  }

  // Cancels any in-flight work and starts a fresh greedy buffering cycle from
  // `initialChunk`. Unlike calling buffer() after a full load (which would be
  // a no-op because _loadStarted stays true), this always re-arms the loader,
  // so seeking within a fully buffered clip or extending the allowed end can
  // resume fetching.
  restart(initialChunk) {
    this.cancel();
    this.loaded = false;
    this._canPlayThrough = false;
    return this.buffer(false, initialChunk);
  }

  _getRange(chunkIndex) {
    const start = chunkIndex * this._chunkSize + chunkIndex;
    const end = Math.min(this._fileSize, start + this._chunkSize);
    return { start, end };
  }

  buffer(preloadOnly = false, initialChunk = 0) {
    if (!this._loadStarted) {
      this._loadStarted = !preloadOnly;
      this._initialChunk = initialChunk;
      this._canPlayThrough = false;
      this._preloadOnly = preloadOnly;
      this._cancelled = false;
      // Re-arm into a fresh generation: any in-flight job left over from a
      // previous cycle (e.g. one still decoding when cancel() ran) must not
      // resolve into this loader's state.
      this._generation += 1;

      this._cursor = createFetchCursor({
        index: initialChunk,
        size: this._clipState.totalChunksCount,
        strategy: preloadOnly ? FetchStrategy.PRELOAD_ONLY : this._fetchStrategy,
      });

      this._fetchNextChunks(this._generation);
    }
    return new Promise((resolve, reject) => {
      const ready = preloadOnly ? this._canPlayThrough : this.loaded;
      if (ready) {
        resolve();
      } else {
        this.once(preloadOnly ? 'canPlayThrough' : 'load', resolve);
        this.once('loaderror', reject);
      }
    });
  }

  _checkCanplaythrough() {
    if (this._canPlayThrough || !this.length) return;
    let loadedChunksCount = 0;
    const preloadBatchSize = Math.min(
      PRELOAD_BATCH_SIZE,
      this._clipState.totalChunksCount - this._initialChunk
    );
    for (let i = this._initialChunk; i < this._clipState.totalChunksCount; i++) {
      const chunk = this._chunks[i];
      if (!chunk || !chunk.duration) break;
      if (++loadedChunksCount >= preloadBatchSize) {
        this._canPlayThrough = true;
        this._fire('canPlayThrough');
        debug('Can play through 1');
        break;
      }
    }
  }

  _calculateMetadata(uint8Array) {
    if (
      !this.metadata ||
      !this._referenceHeader ||
      Object.keys(this.metadata).length === 0 ||
      Object.keys(this._referenceHeader).length === 0
    ) {
      for (let i = 0; i < uint8Array.length; i += 1) {
        // determine some facts about this mp3 file from the initial header
        if (
          uint8Array[i] === 0b11111111 &&
          (uint8Array[i + 1] & 0b11110000) === 0b11110000
        ) {
          // http://www.datavoyage.com/mpgscript/mpeghdr.htm
          this._referenceHeader = {
            mpegVersion: uint8Array[i + 1] & 0b00001000,
            mpegLayer: uint8Array[i + 1] & 0b00000110,
            sampleRate: uint8Array[i + 2] & 0b00001100,
            channelMode: uint8Array[i + 3] & 0b11000000,
          };
          this.metadata = parseMetadata(this._referenceHeader);
          // TODO: do the following checks based on arguments to the library?
          if (
            this.metadata.sampleRate === 44100 &&
            this.metadata.channelMode === 'stereo'
          )
            break;
        }
      }
    }
  }

  _createChunk(uint8Array, index) {
    if (!uint8Array || !Number.isInteger(index)) {
      debug('Loader#_createChunk: Invalid arguments. Resolving with null.');
      return Promise.resolve(null);
    }
    this._calculateMetadata(uint8Array);
    const clip = {
      context: this.context,
      metadata: this.metadata,
      _referenceHeader: this._referenceHeader,
    };
    const chunk = createChunk({
      index,
      clip,
      raw: uint8Array,
    });

    if (useMediaSource()) {
      return Promise.resolve(chunk);
    } else {
      return decodeChunk(chunk, clip);
    }
  }

  _onData(chunk) {
    this._chunks[chunk.index] = chunk;

    if (!this._canPlayThrough) {
      this._checkCanplaythrough();
    }
    if (chunk.raw.length === this._chunkSize + 1 && chunk.duration > 0) {
      this._chunksDuration += chunk.duration;
      this._chunksCount += 1;
    }
  }

  _onProgress(chunkLength, total) {
    this.buffered += chunkLength;
    this.length = total;
    this._fire('loadprogress', { buffered: this.buffered, total });
  }

  _onLoad() {
    const firstChunk = this._chunks[this._initialChunk];
    if (firstChunk && !this.loaded) {
      if (!this._canPlayThrough) {
        this._canPlayThrough = true;
        this._fire('canPlayThrough');
        debug('Can play through 2');
      }
      this.loaded = true;
      this._fire('load');
    }
  }

  _seekFetchCursor() {
    this._cursor = this._cursor.seek(this._clipState.chunkIndex);
  }

  _fetchNextChunks(generation = this._generation) {
    if (this._cancelled || generation !== this._generation) {
      return Promise.resolve();
    }

    const startTime = Date.now();
    const nextChunks = this._cursor
      .chunks()
      .map((chunkIndex) => this._fetchChunk(chunkIndex, generation));

    if (nextChunks.length === 0) {
      return Promise.resolve();
    }

    this._sleep = new CancellableSleep(
      LOAD_BATCH_SIZE * DELAY_BETWEEN_FETCHES - (Date.now() - startTime)
    );

    return Promise.all(nextChunks)
      .then(() => this._sleep.wait())
      .then(() => this._seekFetchCursor())
      .then(() => this._fetchNextChunks(generation))
      .catch((err) => {
        if (err !== SLEEP_CANCELLED) throw err;
      });
  }

  _fetchChunk(chunkIndex, generation = this._generation) {
    if (!!this._clipState.chunks[chunkIndex]) {
      return Promise.resolve();
    }

    const { start, end } = this._getRange(chunkIndex);
    const job = this._createFetchJob(
      this._url,
      this._createChunk.bind(this),
      chunkIndex,
      start,
      end
    );
    this._jobs[chunkIndex] = job;
    return job
      .fetch()
      .then((chunk) => {
        // The loader was cancelled, re-armed (seek/setPlaybackPosition) or
        // disposed while this request was in flight. Its data belongs to an
        // older position and must never be written back into the new state.
        if (this._cancelled || generation !== this._generation) {
          return;
        }

        if (!chunk) return;

        if (this._jobs[chunk.index]) {
          delete this._jobs[chunk.index];
        }

        if (!chunk || !chunk.raw || chunk.raw.length === 0) {
          return Promise.resolve();
        }

        this._onData(chunk);
        this._onProgress(chunk.raw.length, this._fileSize);

        const isLastChunk = chunk.index === this._clipState.totalChunksCount - 1;
        if (isLastChunk) {
          this._onLoad();
        }

        return Promise.resolve();
      })
      .catch((err = {}) => {
        if (this._cancelled || generation !== this._generation) {
          return;
        }
        err.url = this.url;
        err.customCode = 'COULD_NOT_LOAD';
        this._fire('loaderror', err);
        this._loadStarted = false;
      });
  }
}

const decodeChunk = (chunk, clip) => {
  const { buffer } = chunk.buffer();
  return decodeAudioData(buffer)
    .then(checkDecodedAudio(chunk))
    .catch(attemptDecodeRecovery(chunk, clip));
};

// Compatibility: Safari iOS
// Mobile Safari does not implement the Promise-based AudioContext APIs, so
// we have to wrap the callback-based version ourselves to utilize it.
const decodeAudioData = (buffer) =>
  new Promise((res, rej) => getContext().decodeAudioData(buffer, res, rej));

const checkDecodedAudio = (chunk) => () =>
  chunk.duration > 0
    ? chunk
    : Promise.reject(new DecodingError('Got 0 frames when decoding audio buffer'));

// Compatibility: Safari iOS
// The MP3 decoding capabilities of Webkit are limited compared to other
// browsers. When you attempt to use `decodeAudioData` on any MP3 chunk that is
// not aligned to a frame boundary, the operation fails and calls the error
// callback with a `null` error value. Since our chunks are fixed-size blocks
// that do not respect frame boundaries, this will occur for nearly EVERY
// chunk of audio.
//
// With this in mind, this error handler detects this specific `null` failure
// case and realigns the chunk to the first frame header it is able to decode
// from. Then, during playback, chunks are stitched together in a manner
// that respects this realignment so that we never attempt to decode partial
// or incomplete frames.
const attemptDecodeRecovery = (chunk, clip) => (err) => {
  if (err) {
    return Promise.reject(err);
  }

  for (let i = chunk.byteOffset; i < chunk.raw.length - 1; i++) {
    if (isFrameHeader(chunk.raw, i, clip._referenceHeader)) {
      return decodeChunk(createChunk({ ...chunk, byteOffset: i, clip }), clip);
    }
  }
};
