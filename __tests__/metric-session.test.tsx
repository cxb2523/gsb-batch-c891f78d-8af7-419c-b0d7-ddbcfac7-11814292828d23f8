import React from 'react';
import {act, create} from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ReactNativeKinescopeVideo from '../src/components/video';
import {createDeferred, flushPromises, installManifestFetch, makeManifestJson} from './helpers';
import {installMetricFetch} from './metric-helpers';

/**
 * End-to-end over the real player component: manifest requests and metric
 * batch uploads are both controllable, so switches can be reproduced in any
 * order.
 */
function getVideoElement(tree: any) {
	return tree.root.findByType('ReactVideo');
}

describe('playback session follows the manifest lifecycle', () => {
	let manifestFetch: ReturnType<typeof installManifestFetch>;
	let metricFetch: ReturnType<typeof installMetricFetch>;

	beforeEach(() => {
		// Install the manifest mock first, then the metric mock, which delegates
		// non-metric URLs to whatever was installed before it.
		manifestFetch = installManifestFetch();
		metricFetch = installMetricFetch();
	});

	afterEach(() => {
		metricFetch.settleAll();
		metricFetch.restore();
		manifestFetch.restore();
	});

	async function mount(videoId: string) {
		let tree: any;
		await act(async () => {
			tree = create(<ReactNativeKinescopeVideo videoId={videoId} />);
		});
		return tree;
	}

	async function respond(videoId: string, occurrence = 0) {
		await act(async () => {
			manifestFetch.respond(
				manifestFetch.find(videoId, occurrence),
				makeManifestJson({id: videoId}),
			);
			await flushPromises();
		});
	}

	async function switchTo(tree: any, videoId: string) {
		await act(async () => {
			tree.update(<ReactNativeKinescopeVideo videoId={videoId} />);
		});
	}

	it('switching video flushes the old session and starts a new one', async () => {
		const tree = await mount('video-1');
		await respond('video-1');

		expect(getVideoElement(tree).props.source.uri).toBe('https://cdn/video-1/master.m3u8');

		// Queue an event for video-1 via the native player callback.
		await act(async () => {
			getVideoElement(tree).props.onLoad({currentTime: 0, duration: 120});
			await flushPromises();
		});
		expect(metricFetch.batches).toHaveLength(0);

		await switchTo(tree, 'video-2');
		await respond('video-2');

		// The queued video-1 events were flushed with the old session media.
		expect(metricFetch.batches).toHaveLength(1);
		const flushed = metricFetch.batches[0];
		expect(flushed.media?.videoID).toBe('video-1');
		expect(flushed.events.map(e => e.type)).toEqual(['player_load']);
		expect(getVideoElement(tree).props.source.uri).toBe('https://cdn/video-2/master.m3u8');

		// A new event belongs to video-2 and carries a fresh viewing id.
		await act(async () => {
			getVideoElement(tree).props.onLoad({currentTime: 0, duration: 90});
			await flushPromises();
		});
		await act(async () => {
			tree.unmount();
			await flushPromises();
		});

		expect(metricFetch.batches).toHaveLength(2);
		const video2Batch = metricFetch.batches[1];
		expect(video2Batch.media?.videoID).toBe('video-2');
		expect(video2Batch.events.map(e => e.type)).toEqual(['player_load']);
		expect(video2Batch.session?.viewID).not.toBe(flushed.session?.viewID);
		// Same installation, different view.
		expect(video2Batch.session?.iD).toBe(flushed.session?.iD);
		expect(flushed.session?.viewID).toBeTruthy();
	});

	it('events queued while an old session flush is in flight stay with the new session', async () => {
		const tree = await mount('video-1');
		await respond('video-1');

		await act(async () => {
			getVideoElement(tree).props.onLoad({currentTime: 0, duration: 120});
			await flushPromises();
		});

		// Force an uncached client-id lookup so the flush of video-1 stalls
		// between draining its queue and sending the batch.
		(AsyncStorage.getItem as jest.Mock).mockClear();
		const clientIdLookup = createDeferred<string | null>();
		(AsyncStorage.getItem as jest.Mock).mockImplementationOnce(() => clientIdLookup.promise);

		await switchTo(tree, 'video-2');
		await respond('video-2');

		// The old flush is stalled: nothing has been sent yet.
		expect(metricFetch.batches).toHaveLength(0);

		// A new event arrives while the old flush is still in flight.
		await act(async () => {
			getVideoElement(tree).props.onLoad({currentTime: 0, duration: 30});
			await flushPromises();
		});

		// Let the old flush complete. It must carry only video-1's event.
		await act(async () => {
			clientIdLookup.resolve('client-id');
			await flushPromises();
		});
		expect(metricFetch.batches).toHaveLength(1);
		expect(metricFetch.batches[0].media?.videoID).toBe('video-1');
		expect(metricFetch.batches[0].events.map(e => e.type)).toEqual(['player_load']);

		// The event created during the switch was not taken by the old session:
		// it is still queued and is flushed with the new session on unmount.
		await act(async () => {
			tree.unmount();
			await flushPromises();
		});
		expect(metricFetch.batches).toHaveLength(2);
		expect(metricFetch.batches[1].media?.videoID).toBe('video-2');
		expect(metricFetch.batches[1].events.map(e => e.type)).toEqual(['player_load']);
		expect(metricFetch.batches[1].session?.viewID).not.toBe(metricFetch.batches[0].session?.viewID);
	});

	it('a late manifest response cannot rebind the session to the old video', async () => {
		const tree = await mount('video-1');
		const firstRequest = manifestFetch.find('video-1');

		// Switched away before video-1 ever resolved.
		await switchTo(tree, 'video-2');
		await respond('video-2');

		await act(async () => {
			getVideoElement(tree).props.onLoad({currentTime: 0, duration: 60});
			await flushPromises();
		});

		// Now the stale response arrives.
		await act(async () => {
			manifestFetch.respond(firstRequest, makeManifestJson({id: 'video-1'}));
			await flushPromises();
		});
		expect(getVideoElement(tree).props.source.uri).toBe('https://cdn/video-2/master.m3u8');

		await act(async () => {
			tree.unmount();
			await flushPromises();
		});

		expect(metricFetch.batches).toHaveLength(1);
		expect(metricFetch.batches[0].media?.videoID).toBe('video-2');
		expect(metricFetch.batches[0].events.map(e => e.type)).toEqual(['player_load']);
	});

	it('unmount performs the final flush and stops its timers', async () => {
		const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
		const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');

		const tree = await mount('video-1');
		await respond('video-1');

		await act(async () => {
			getVideoElement(tree).props.onLoad({currentTime: 0, duration: 30});
			await flushPromises();
		});

		const createdIds = setIntervalSpy.mock.results
			.map(result => result.value)
			.filter(value => typeof value === 'number' || typeof value === 'object');

		await act(async () => {
			tree.unmount();
			await flushPromises();
		});

		expect(metricFetch.batches).toHaveLength(1);
		expect(metricFetch.batches[0].media?.videoID).toBe('video-1');

		const clearedIds = clearIntervalSpy.mock.calls.map(call => call[0]);
		createdIds.forEach(id => {
			expect(clearedIds).toContain(id);
		});

		clearIntervalSpy.mockRestore();
		setIntervalSpy.mockRestore();
	});
});
