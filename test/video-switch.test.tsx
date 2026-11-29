import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import ReactNativeKinescopeVideo from '../src/components/video';
import {Batch} from '../src/hooks/metric/protobuf/metrics';
import {fetch as metricFetch} from 'react-native-fetch-api';
import {__resetUuidCounter} from 'react-native-uuid';
import {__resetStorage} from '@react-native-async-storage/async-storage';
import {__resetVideoPropsLog, videoPropsLog} from 'react-native-video';
import {Platform} from 'react-native';
import {deferred, manifestResponse, Deferred} from './helpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const metricFetchMock = metricFetch as unknown as ReturnType<typeof vi.fn>;

type PendingFetch = {url: string; request: Deferred<any>};

let manifestFetches: PendingFetch[];

function lastManifestFetch(): PendingFetch {
	expect(manifestFetches.length).toBeGreaterThan(0);
	return manifestFetches[manifestFetches.length - 1];
}

function sentBatches(): Batch[] {
	return metricFetchMock.mock.calls.map(call => Batch.fromBinary(call[1].body as Uint8Array));
}

function lastVideoProps(): any {
	expect(videoPropsLog.length).toBeGreaterThan(0);
	return videoPropsLog[videoPropsLog.length - 1];
}

async function settle() {
	await act(async () => {
		await Promise.resolve();
	});
}

beforeEach(() => {
	manifestFetches = [];
	metricFetchMock.mockClear();
	__resetUuidCounter();
	__resetStorage();
	__resetVideoPropsLog();
	(Platform as any).OS = 'android';
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			const request = deferred<any>();
			manifestFetches.push({url, request});
			return request.promise;
		}),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('<ReactNativeKinescopeVideo /> switching videos', () => {
	it('points source, subtitles and metric session at the new video after a switch', async () => {
		let renderer!: TestRenderer.ReactTestRenderer;
		await act(async () => {
			renderer = TestRenderer.create(<ReactNativeKinescopeVideo videoId="A" paused={false} />);
		});
		expect(lastManifestFetch().url).toContain('/A.json');

		await act(async () => {
			lastManifestFetch().request.resolve(manifestResponse('A'));
		});
		await settle();

		// Player is configured for video A.
		expect(lastVideoProps().source.uri).toBe('https://dash/A.mpd');
		expect(lastVideoProps().textTracks[0].title).toBe('English A');

		// Generate a metric event while watching A.
		await act(async () => {
			lastVideoProps().onSeek({currentTime: 10, seekTime: 20});
		});

		// Switch to video B before anything else happens.
		await act(async () => {
			renderer.update(<ReactNativeKinescopeVideo videoId="B" paused={false} />);
		});
		await settle();

		// The A-session queue was flushed on switch: media A, first watching id.
		expect(metricFetchMock).toHaveBeenCalledTimes(1);
		const batchA = sentBatches()[0];
		expect(batchA.media.videoID).toBe('A');
		expect(batchA.events.map(e => e.type)).toEqual(['seek']);

		// New manifest request for B is in flight.
		expect(lastManifestFetch().url).toContain('/B.json');
		await act(async () => {
			lastManifestFetch().request.resolve(manifestResponse('B'));
		});
		await settle();

		// Player is now configured for video B.
		expect(lastVideoProps().source.uri).toBe('https://dash/B.mpd');
		expect(lastVideoProps().textTracks[0].title).toBe('English B');

		// Generate a metric event while watching B, then unmount.
		await act(async () => {
			lastVideoProps().onSeek({currentTime: 1, seekTime: 2});
		});
		await act(async () => {
			renderer.unmount();
		});
		await settle();

		// Unmount flushed the rest: media B with a fresh watching id.
		expect(metricFetchMock).toHaveBeenCalledTimes(2);
		const batchB = sentBatches()[1];
		expect(batchB.media.videoID).toBe('B');
		expect(batchB.events.map(e => e.type)).toEqual(['seek']);
		expect(batchB.session.viewID).not.toBe(batchA.session.viewID);
	});

	it('keeps the player on the new video when the old manifest arrives late', async () => {
		let renderer!: TestRenderer.ReactTestRenderer;
		await act(async () => {
			renderer = TestRenderer.create(<ReactNativeKinescopeVideo videoId="A" paused={false} />);
		});
		const staleFetch = lastManifestFetch();

		// Switch to B before A's manifest arrives.
		await act(async () => {
			renderer.update(<ReactNativeKinescopeVideo videoId="B" paused={false} />);
		});
		await act(async () => {
			lastManifestFetch().request.resolve(manifestResponse('B'));
		});
		await settle();
		expect(lastVideoProps().source.uri).toBe('https://dash/B.mpd');

		// The stale manifest for A arrives late and must be ignored.
		await act(async () => {
			staleFetch.request.resolve(manifestResponse('A'));
		});
		await settle();

		expect(lastVideoProps().source.uri).toBe('https://dash/B.mpd');
		expect(lastVideoProps().textTracks[0].title).toBe('English B');

		// Metric events still go to the B session.
		await act(async () => {
			lastVideoProps().onSeek({currentTime: 3, seekTime: 4});
		});
		await act(async () => {
			renderer.unmount();
		});
		await settle();

		const batches = sentBatches();
		expect(batches.length).toBeGreaterThan(0);
		const lastBatch = batches[batches.length - 1];
		expect(lastBatch.media.videoID).toBe('B');
	});
});
