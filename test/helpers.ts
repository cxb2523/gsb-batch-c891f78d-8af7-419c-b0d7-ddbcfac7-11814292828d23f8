export type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason?: any) => void;
};

export function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason?: any) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return {promise, resolve, reject};
}

/** A manifest payload as served by https://kinescope.io/<videoId>.json */
export function manifestJson(videoId: string) {
	return {
		id: videoId,
		type: 'vod',
		workspace_id: `ws-${videoId}`,
		project_id: `pr-${videoId}`,
		folder_id: `fo-${videoId}`,
		title: `Video ${videoId}`,
		poster: {url: `https://poster/${videoId}.jpg`},
		subtitles: [
			{description: `English ${videoId}`, language: 'en', url: `https://subs/${videoId}.vtt`},
		],
		chapters: {items: [{time: 1, title: `Intro ${videoId}`}]},
		quality_map: [
			{name: '720p', label: 'HD', height: 720},
			{name: '360p', label: 'SD', height: 360},
		],
		hls_link: `https://hls/${videoId}.m3u8`,
		dash_link: `https://dash/${videoId}.mpd`,
	};
}

export function manifestResponse(videoId: string) {
	return {json: () => Promise.resolve(manifestJson(videoId))};
}
