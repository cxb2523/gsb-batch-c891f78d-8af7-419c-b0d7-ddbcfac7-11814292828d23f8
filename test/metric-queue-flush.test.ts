import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {EventLogEntry, MetricQueue} from '../src/hooks/metric/metric-queue';
import {MetricMediaTypes, MetricQueueFlush} from '../src/hooks/metric/metric-queue-flush';
import {Batch} from '../src/hooks/metric/protobuf/metrics';
import {METRIC_OPTIONS} from '../src/hooks/metric/contants';
import {fetch} from 'react-native-fetch-api';
import {__resetUuidCounter} from 'react-native-uuid';
import {__resetStorage, __setGetItemImpl} from '@react-native-async-storage/async-storage';
import {deferred} from './helpers';

const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;

function media(videoId: string): MetricMediaTypes {
	return {
		type: 'vod',
		videoId,
		workspaceId: `ws-${videoId}`,
		projectId: `pr-${videoId}`,
		folderId: `fo-${videoId}`,
	};
}

function playbackEntry(eventType: string): EventLogEntry {
	return {
		type: 'playback',
		data: {
			timestamp: 1,
			type: eventType,
			value: 0,
			watchedSec: 0,
			previewPos: 0,
			currentPos: 0,
			duration: 0,
			properties: {volume: 100, speed: 1, isMuted: false, isFullscreen: false, quality: 'auto'},
		},
	};
}

function sentBatches(): Batch[] {
	return fetchMock.mock.calls.map(call => Batch.fromBinary(call[1].body as Uint8Array));
}

beforeEach(() => {
	fetchMock.mockClear();
	__resetUuidCounter();
	__resetStorage();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('MetricQueueFlush', () => {
	it('flushes the old queue with the old session, then binds the new media with a new watchingId', async () => {
		const queue = new MetricQueue();
		const flusher = new MetricQueueFlush({queue, media: media('A')});
		const watchingA = flusher.watchingId;

		queue.add(playbackEntry('play'));
		await flusher.setMedia(media('B'));

		// The switch flushed the pending events against the OLD media/session.
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const batch1 = sentBatches()[0];
		expect(batch1.media.videoID).toBe('A');
		expect(batch1.session.viewID).toBe(watchingA);
		expect(batch1.events.map(e => e.type)).toEqual(['play']);

		// A new watching session was started and the new media bound.
		expect(flusher.watchingId).not.toBe(watchingA);
		expect(flusher.media?.videoId).toBe('B');

		// New events are reported against the new media/session.
		queue.add(playbackEntry('pause'));
		await flusher.flash();

		const batch2 = sentBatches()[1];
		expect(batch2.media.videoID).toBe('B');
		expect(batch2.session.viewID).toBe(flusher.watchingId);
		expect(batch2.events.map(e => e.type)).toEqual(['pause']);
	});

	it('does not carry events that arrive during a flush into the old session', async () => {
		// Keep the client-id lookup pending so the switch flush stays in flight.
		const gate = deferred<string | null>();
		__setGetItemImpl(() => gate.promise);

		const queue = new MetricQueue();
		const flusher = new MetricQueueFlush({queue, media: media('A')});
		const watchingA = flusher.watchingId;

		queue.add(playbackEntry('play'));
		const switching = flusher.setMedia(media('B'));

		// This event arrives while the old-session flush is still in flight.
		queue.add(playbackEntry('pause'));

		gate.resolve('client-1');
		await switching;

		// The old-session batch contains only the events present at flush start.
		expect(sentBatches()).toHaveLength(1);
		const batch1 = sentBatches()[0];
		expect(batch1.media.videoID).toBe('A');
		expect(batch1.session.viewID).toBe(watchingA);
		expect(batch1.events.map(e => e.type)).toEqual(['play']);

		// The late event stayed in the queue and goes out with the new session.
		expect(queue.queue.size).toBe(1);
		await flusher.flash();

		const batch2 = sentBatches()[1];
		expect(batch2.media.videoID).toBe('B');
		expect(batch2.session.viewID).toBe(flusher.watchingId);
		expect(batch2.events.map(e => e.type)).toEqual(['pause']);
	});

	it('stop() performs a final flush and clears the interval timer', async () => {
		vi.useFakeTimers();

		const queue = new MetricQueue();
		const flusher = new MetricQueueFlush({queue, media: media('A')});
		flusher.start();

		queue.add(playbackEntry('play'));
		await vi.advanceTimersByTimeAsync(METRIC_OPTIONS.interval);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(sentBatches()[0].events.map(e => e.type)).toEqual(['play']);

		// Final flush on stop delivers the remaining events.
		queue.add(playbackEntry('pause'));
		flusher.stop();
		await vi.advanceTimersByTimeAsync(1);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(sentBatches()[1].events.map(e => e.type)).toEqual(['pause']);

		// The timer is gone: nothing more is sent afterwards.
		queue.add(playbackEntry('seek'));
		await vi.advanceTimersByTimeAsync(METRIC_OPTIONS.interval * 5);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('start() is idempotent and stop() is safe to call twice', async () => {
		vi.useFakeTimers();

		const queue = new MetricQueue();
		const flusher = new MetricQueueFlush({queue, media: media('A')});
		flusher.start();
		flusher.start();

		queue.add(playbackEntry('play'));
		await vi.advanceTimersByTimeAsync(METRIC_OPTIONS.interval);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		flusher.stop();
		flusher.stop();
		await vi.advanceTimersByTimeAsync(METRIC_OPTIONS.interval * 5);
		// Only the final flush of stop() could add a call; queue was empty.
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
