/**
 * Utilities shared by the tests. They let a test control the order in which
 * manifest requests resolve, which is exactly what "old request arrives late"
 * needs to reproduce.
 */

export type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
};

export function createDeferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return {promise, resolve, reject};
}

export type ManifestFixtureOverrides = {
	id?: string;
	title?: string;
	subtitles?: {description: string; language: string; url: string}[];
	quality_map?: {label: string; name: string; height: number}[];
	hls_link?: string;
	dash_link?: string;
};

export function makeManifestJson(overrides: ManifestFixtureOverrides = {}) {
	const id = overrides.id ?? 'video-1';
	return {
		id,
		type: 'vod',
		workspace_id: `ws-${id}`,
		project_id: `pj-${id}`,
		folder_id: `fd-${id}`,
		title: overrides.title ?? `Title ${id}`,
		poster: {url: `https://cdn/${id}/poster.jpg`},
		subtitles: overrides.subtitles ?? [],
		chapters: {items: []},
		hls_link: overrides.hls_link ?? `https://cdn/${id}/master.m3u8`,
		dash_link: overrides.dash_link ?? '',
		quality_map: overrides.quality_map ?? [
			{label: '720p', name: '720p', height: 720},
			{label: '1080p', name: '1080p', height: 1080},
		],
	};
}

export type TrackedManifestRequest = {
	url: string;
	videoId: string;
	headers: Record<string, string>;
	deferred: Deferred<{json: () => Promise<unknown>}>;
};

/**
 * Installs a controllable global.fetch for manifest requests. Each call is
 * recorded together with its deferred response so the test decides when and
 * with what payload it settles.
 */
export function installManifestFetch() {
	const requests: TrackedManifestRequest[] = [];

	const fetchMock = (url: string, init?: {headers?: Record<string, string>}) => {
		const match = /\/\/([^/]+)\/([^.?]+)\.json/.exec(url);
		const videoId = match ? match[2] : '';
		const deferred = createDeferred<{json: () => Promise<unknown>}>();
		requests.push({
			url,
			videoId,
			headers: (init?.headers as Record<string, string>) ?? {},
			deferred,
		});
		return deferred.promise;
	};

	const originalFetch = globalThis.fetch;
	(globalThis as any).fetch = jest.fn(fetchMock);

	return {
		requests,
		respond(request: TrackedManifestRequest, json: unknown) {
			request.deferred.resolve({json: async () => json});
		},
		reject(request: TrackedManifestRequest, error: unknown) {
			request.deferred.reject(error);
		},
		find(videoId: string, occurrence = 0) {
			return requests.filter(r => r.videoId === videoId)[occurrence];
		},
		restore() {
			(globalThis as any).fetch = originalFetch;
		},
	};
}

/** Flushes pending timers/microtasks so async chains can progress. */
export function flushPromises(): Promise<void> {
	return new Promise<void>(resolve => setTimeout(() => resolve(), 0));
}
