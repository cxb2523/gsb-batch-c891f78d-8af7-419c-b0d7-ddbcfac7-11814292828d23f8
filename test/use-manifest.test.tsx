import React from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import useManifest from '../src/hooks/use-manifest';
import {deferred, manifestResponse, Deferred} from './helpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type PendingFetch = {url: string; request: Deferred<any>};

let pendingFetches: PendingFetch[];

function lastFetch(): PendingFetch {
	expect(pendingFetches.length).toBeGreaterThan(0);
	return pendingFetches[pendingFetches.length - 1];
}

function makeEvents() {
	return {
		onManifestLoadStart: vi.fn(),
		onManifestLoad: vi.fn(),
		onManifestError: vi.fn(),
	};
}

type Events = ReturnType<typeof makeEvents>;

let latestState: {loading: boolean; manifest: any};

function Harness({videoId, events}: {videoId: string; events: Events}) {
	const state = useManifest({
		videoId,
		referer: 'https://referer.example',
		drmAuthToken: 'token',
		...events,
	});
	latestState = state;
	return null;
}

async function render(videoId: string, events: Events) {
	let renderer!: TestRenderer.ReactTestRenderer;
	await act(async () => {
		renderer = TestRenderer.create(<Harness videoId={videoId} events={events} />);
	});
	return renderer;
}

async function rerender(renderer: TestRenderer.ReactTestRenderer, videoId: string, events: Events) {
	await act(async () => {
		renderer.update(<Harness videoId={videoId} events={events} />);
	});
}

beforeEach(() => {
	pendingFetches = [];
	latestState = {loading: true, manifest: null};
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			const request = deferred<any>();
			pendingFetches.push({url, request});
			return request.promise;
		}),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('useManifest', () => {
	it('loads the manifest for the current videoId', async () => {
		const events = makeEvents();
		await render('A', events);

		expect(lastFetch().url).toContain('/A.json');
		expect(events.onManifestLoadStart).toHaveBeenCalledTimes(1);
		expect(latestState.loading).toBe(true);

		await act(async () => {
			lastFetch().request.resolve(manifestResponse('A'));
		});

		expect(latestState.loading).toBe(false);
		expect(latestState.manifest.id).toBe('A');
		expect(latestState.manifest.hlsLink).toBe('https://hls/A.m3u8');
		expect(events.onManifestLoad).toHaveBeenCalledTimes(1);
		expect(events.onManifestLoad.mock.calls[0][0].title).toBe('Video A');
		expect(events.onManifestError).not.toHaveBeenCalled();
	});

	it('points the manifest at the new video after switching videoId', async () => {
		const events = makeEvents();
		const renderer = await render('A', events);
		await act(async () => {
			lastFetch().request.resolve(manifestResponse('A'));
		});
		expect(latestState.manifest.id).toBe('A');

		await rerender(renderer, 'B', events);

		// New request takes over the loading state immediately.
		expect(lastFetch().url).toContain('/B.json');
		expect(latestState.loading).toBe(true);
		expect(latestState.manifest).toBe(null);

		await act(async () => {
			lastFetch().request.resolve(manifestResponse('B'));
		});

		expect(latestState.loading).toBe(false);
		expect(latestState.manifest.id).toBe('B');
		expect(events.onManifestLoad).toHaveBeenCalledTimes(2);
		expect(events.onManifestLoad.mock.calls[1][0].title).toBe('Video B');
	});

	it('ignores a late response of the previous request after switching', async () => {
		const events = makeEvents();
		const renderer = await render('A', events);
		const staleRequest = lastFetch();

		await rerender(renderer, 'B', events);
		await act(async () => {
			lastFetch().request.resolve(manifestResponse('B'));
		});
		expect(latestState.manifest.id).toBe('B');

		// The old request resolves after the new one: it must be discarded.
		await act(async () => {
			staleRequest.request.resolve(manifestResponse('A'));
		});

		expect(latestState.loading).toBe(false);
		expect(latestState.manifest.id).toBe('B');
		expect(events.onManifestLoad).toHaveBeenCalledTimes(1);
		expect(events.onManifestLoad.mock.calls[0][0].title).toBe('Video B');
		expect(events.onManifestError).not.toHaveBeenCalled();
	});

	it('ignores a late error of the previous request after switching', async () => {
		const events = makeEvents();
		const renderer = await render('A', events);
		const staleRequest = lastFetch();

		await rerender(renderer, 'B', events);

		// The old request fails late: it must not surface an error nor
		// clobber the in-flight loading state of the new request.
		await act(async () => {
			staleRequest.request.reject(new Error('stale failure'));
		});

		expect(events.onManifestError).not.toHaveBeenCalled();
		expect(latestState.loading).toBe(true);
		expect(latestState.manifest).toBe(null);

		await act(async () => {
			lastFetch().request.resolve(manifestResponse('B'));
		});
		expect(latestState.loading).toBe(false);
		expect(latestState.manifest.id).toBe('B');
	});

	it('recovers on the next switch after a failed request', async () => {
		const events = makeEvents();
		const renderer = await render('A', events);

		await act(async () => {
			lastFetch().request.reject(new Error('boom'));
		});

		expect(events.onManifestError).toHaveBeenCalledTimes(1);
		expect(latestState.loading).toBe(false);
		expect(latestState.manifest).toBe(null);

		// Switching again starts a fresh request that can still succeed.
		await rerender(renderer, 'B', events);
		expect(latestState.loading).toBe(true);

		await act(async () => {
			lastFetch().request.resolve(manifestResponse('B'));
		});

		expect(latestState.loading).toBe(false);
		expect(latestState.manifest.id).toBe('B');
		expect(events.onManifestLoad).toHaveBeenCalledTimes(1);
		expect(events.onManifestError).toHaveBeenCalledTimes(1);
	});

	it('does not write state or fire callbacks after unmount', async () => {
		const events = makeEvents();
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const renderer = await render('A', events);
		const staleRequest = lastFetch();

		await act(async () => {
			renderer.unmount();
		});

		await act(async () => {
			staleRequest.request.resolve(manifestResponse('A'));
		});

		expect(events.onManifestLoad).not.toHaveBeenCalled();
		expect(events.onManifestError).not.toHaveBeenCalled();
		expect(consoleError).not.toHaveBeenCalled();
	});
});
