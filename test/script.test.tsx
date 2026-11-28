import {act, render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import KinescopePlayer from '../src/player';
import {PLAYER_LATEST} from '../src/constant';
import {NODE_JS_ID} from '../src/loader';
import {DEFAULT_TIMEOUT, DEFAULT_RETRY_DELAY} from '../src/tools/script';
import {createMockApi, getScriptTag, scriptTags} from './helpers';

async function tick(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

/** Fails the current script tag. */
async function failScript() {
	const tag = getScriptTag();
	expect(tag, 'script tag').not.toBeNull();
	await act(async () => {
		tag!.dispatchEvent(new Event('error'));
	});
}

/** Installs the API and fires `load` on the current script tag. */
async function loadScript() {
	const api = createMockApi();
	const tag = getScriptTag();
	expect(tag, 'script tag').not.toBeNull();
	await act(async () => {
		(window as any).Kinescope = {IframePlayer: api.IframePlayer};
		tag!.dispatchEvent(new Event('load'));
	});
	await tick();
	return api;
}

/** Fails the first attempt and all retries. */
async function failAllAttempts() {
	await failScript();
	await tick(DEFAULT_RETRY_DELAY);
	await failScript();
	await tick(DEFAULT_RETRY_DELAY);
	await failScript();
	await tick();
}

function insertForeignTag() {
	const tag = document.createElement('script');
	tag.id = NODE_JS_ID;
	tag.src = PLAYER_LATEST;
	document.body.appendChild(tag);
	return tag;
}

describe('IFrame API script loading', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('script error: retries, then onJSLoadError; the tag is removed and the next player loads again', async () => {
		const onJSLoadError1 = vi.fn();
		render(<KinescopePlayer videoId="v1" onJSLoadError={onJSLoadError1} />);
		await tick();
		expect(getScriptTag()!.src).toBe(PLAYER_LATEST);

		await failAllAttempts();
		expect(onJSLoadError1).toHaveBeenCalledTimes(1);
		expect(onJSLoadError1.mock.calls[0][0]).toBeInstanceOf(Event);
		expect(getScriptTag()).toBeNull();

		const onInit2 = vi.fn();
		const onJSLoadError2 = vi.fn();
		render(<KinescopePlayer videoId="v2" onInit={onInit2} onJSLoadError={onJSLoadError2} />);
		await tick();
		expect(scriptTags()).toHaveLength(1);

		const api = await loadScript();
		expect(api.create).toHaveBeenCalledTimes(1);
		api.pending[0].resolve();
		await tick();
		expect(onInit2).toHaveBeenCalledTimes(1);
		expect(onJSLoadError2).not.toHaveBeenCalled();
	});

	it('script error while other players wait for the tag: every player gets onJSLoadError', async () => {
		const errors = [vi.fn(), vi.fn(), vi.fn()];
		render(
			<>
				{errors.map((onJSLoadError, i) => (
					<KinescopePlayer key={i} videoId={`v${i}`} onJSLoadError={onJSLoadError} />
				))}
			</>,
		);
		await tick();
		expect(scriptTags()).toHaveLength(1);

		await failAllAttempts();
		errors.forEach(onJSLoadError => expect(onJSLoadError).toHaveBeenCalledTimes(1));
		expect(getScriptTag()).toBeNull();
	});

	it('successful retry after an error leads to onInit for every waiting player', async () => {
		const onInit1 = vi.fn();
		const onInit2 = vi.fn();
		const onJSLoadError = vi.fn();
		render(
			<>
				<KinescopePlayer videoId="v1" onInit={onInit1} onJSLoadError={onJSLoadError} />
				<KinescopePlayer videoId="v2" onInit={onInit2} onJSLoadError={onJSLoadError} />
			</>,
		);
		await tick();

		await failScript();
		expect(getScriptTag()).toBeNull();
		await tick(DEFAULT_RETRY_DELAY);
		expect(scriptTags()).toHaveLength(1);

		const api = await loadScript();
		expect(api.create).toHaveBeenCalledTimes(2);
		api.pending.forEach(p => p.resolve());
		await tick();
		expect(onInit1).toHaveBeenCalledTimes(1);
		expect(onInit2).toHaveBeenCalledTimes(1);
		expect(onJSLoadError).not.toHaveBeenCalled();
	});

	it('foreign tag that is still loading: waits for it, does not load the script twice', async () => {
		const foreign = insertForeignTag();
		const onInit = vi.fn();
		render(<KinescopePlayer videoId="v1" onInit={onInit} />);
		await tick(DEFAULT_TIMEOUT - 1);
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()).toBe(foreign);

		const api = await loadScript();
		expect(getScriptTag()).toBe(foreign);
		expect(api.create).toHaveBeenCalledTimes(1);
		api.pending[0].resolve();
		await tick();
		expect(onInit).toHaveBeenCalledTimes(1);
	});

	it('foreign tag that has already failed: removed after the timeout, the script is loaded again', async () => {
		const foreign = insertForeignTag();
		const onInit = vi.fn();
		render(<KinescopePlayer videoId="v1" onInit={onInit} />);
		await tick(DEFAULT_TIMEOUT);

		expect(foreign.isConnected).toBe(false);
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()).not.toBe(foreign);

		const api = await loadScript();
		api.pending[0].resolve();
		await tick();
		expect(onInit).toHaveBeenCalledTimes(1);
	});

	it('foreign tag that fails while waited for: removed at once, the script is loaded again', async () => {
		const foreign = insertForeignTag();
		render(<KinescopePlayer videoId="v1" />);
		await tick();
		await act(async () => {
			foreign.dispatchEvent(new Event('error'));
		});
		await tick();

		expect(foreign.isConnected).toBe(false);
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()).not.toBe(foreign);
		const api = await loadScript();
		expect(api.create).toHaveBeenCalledTimes(1);
	});

	it('unmounted player does not get onJSLoadError', async () => {
		const onJSLoadError = vi.fn();
		const {unmount} = render(<KinescopePlayer videoId="v1" onJSLoadError={onJSLoadError} />);
		await tick();
		unmount();
		await failAllAttempts();
		expect(onJSLoadError).not.toHaveBeenCalled();
	});

	it('own script request that never answers: the attempt times out and is retried', async () => {
		const onJSLoadError = vi.fn();
		const onInit = vi.fn();
		render(<KinescopePlayer videoId="v1" onInit={onInit} onJSLoadError={onJSLoadError} />);
		await tick();
		const stalled = getScriptTag()!;

		await tick(DEFAULT_TIMEOUT - 1);
		expect(stalled.isConnected).toBe(true);
		await tick(1);
		expect(stalled.isConnected).toBe(false);

		await tick(DEFAULT_RETRY_DELAY);
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()).not.toBe(stalled);

		const api = await loadScript();
		api.pending[0].resolve();
		await tick();
		expect(onInit).toHaveBeenCalledTimes(1);
		expect(onJSLoadError).not.toHaveBeenCalled();
	});

	it('own script request that never answers on every attempt: onJSLoadError', async () => {
		const onJSLoadError = vi.fn();
		render(<KinescopePlayer videoId="v1" onJSLoadError={onJSLoadError} />);
		await tick();
		await tick(DEFAULT_TIMEOUT + DEFAULT_RETRY_DELAY);
		await tick(DEFAULT_TIMEOUT + DEFAULT_RETRY_DELAY);
		expect(onJSLoadError).not.toHaveBeenCalled();
		await tick(DEFAULT_TIMEOUT);

		expect(onJSLoadError).toHaveBeenCalledTimes(1);
		expect(onJSLoadError.mock.calls[0][0]).toBeInstanceOf(Error);
		expect(getScriptTag()).toBeNull();
	});

	it('onJSLoadError that throws: reported as an error, no unhandled rejection', async () => {
		const reportError = vi.spyOn(globalThis, 'reportError').mockImplementation(() => {});
		const error = new Error('consumer bug');
		render(
			<KinescopePlayer
				videoId="v1"
				onJSLoadError={() => {
					throw error;
				}}
			/>,
		);
		await tick();
		await failAllAttempts();
		expect(reportError).toHaveBeenCalledWith(error);
		reportError.mockRestore();
	});

	it('playerScriptUrl sets the script URL', async () => {
		const src = 'https://player.kinescope.io/v2.202.2/iframe.player.js';
		render(<KinescopePlayer videoId="v1" playerScriptUrl={src} />);
		await tick();
		expect(getScriptTag()!.src).toBe(src);
	});
});

const SRC_A = 'https://player.kinescope.io/v1/iframe.player.js';
const SRC_B = 'https://player.kinescope.io/v2/iframe.player.js';

/** Fails the script tag of the given URL (there may be several tags in the document). */
async function failScriptBySrc(src: string) {
	const tags = Array.from(scriptTags()).filter(tag => (tag as HTMLScriptElement).src === src);
	expect(tags, `script tag for ${src}`).toHaveLength(1);
	await act(async () => {
		tags[0].dispatchEvent(new Event('error'));
	});
}

/** Installs the API and fires `load` on the script tag of the given URL. */
async function loadScriptBySrc(src: string) {
	const api = createMockApi();
	const tags = Array.from(scriptTags()).filter(tag => (tag as HTMLScriptElement).src === src);
	expect(tags, `script tag for ${src}`).toHaveLength(1);
	await act(async () => {
		(window as any).Kinescope = {IframePlayer: api.IframePlayer};
		tags[0].dispatchEvent(new Event('load'));
	});
	await tick();
	return api;
}

describe('IFrame API script loading: state per script URL', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('same URL mounted concurrently: one request, one success for every player', async () => {
		const onInit1 = vi.fn();
		const onInit2 = vi.fn();
		const onJSLoad1 = vi.fn();
		const onJSLoad2 = vi.fn();
		render(
			<>
				<KinescopePlayer
					videoId="v1"
					playerScriptUrl={SRC_A}
					onJSLoad={onJSLoad1}
					onInit={onInit1}
				/>
				<KinescopePlayer
					videoId="v2"
					playerScriptUrl={SRC_A}
					onJSLoad={onJSLoad2}
					onInit={onInit2}
				/>
			</>,
		);
		await tick();
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()!.src).toBe(SRC_A);

		const api = await loadScriptBySrc(SRC_A);
		expect(api.create).toHaveBeenCalledTimes(2);
		api.pending.forEach(p => p.resolve());
		await tick();
		expect(onJSLoad1).toHaveBeenCalledTimes(1);
		expect(onJSLoad2).toHaveBeenCalledTimes(1);
		expect(onInit1).toHaveBeenCalledTimes(1);
		expect(onInit2).toHaveBeenCalledTimes(1);
	});

	it('different URLs mounted concurrently: each one loads its own script', async () => {
		const onInitA = vi.fn();
		const onInitB = vi.fn();
		render(
			<>
				<KinescopePlayer videoId="a" playerScriptUrl={SRC_A} onInit={onInitA} />
				<KinescopePlayer videoId="b" playerScriptUrl={SRC_B} onInit={onInitB} />
			</>,
		);
		await tick();
		expect(scriptTags()).toHaveLength(2);
		const sources = Array.from(scriptTags()).map(tag => (tag as HTMLScriptElement).src);
		expect(sources).toEqual(expect.arrayContaining([SRC_A, SRC_B]));

		/* loading B does not resolve the request for A and the other way round */
		const apiB = await loadScriptBySrc(SRC_B);
		expect(apiB.create).toHaveBeenCalledTimes(1);
		expect(apiB.create.mock.calls[0][1].url).toBe('https://kinescope.io/embed/b');
		expect(onInitA).not.toHaveBeenCalled();
		expect(getScriptTag()).not.toBeNull();

		const apiA = await loadScriptBySrc(SRC_A);
		expect(apiA.create).toHaveBeenCalledTimes(1);
		expect(apiA.create.mock.calls[0][1].url).toBe('https://kinescope.io/embed/a');
		apiA.pending.forEach(p => p.resolve());
		apiB.pending.forEach(p => p.resolve());
		await tick();
		expect(onInitA).toHaveBeenCalledTimes(1);
		expect(onInitB).toHaveBeenCalledTimes(1);
	});

	it('a URL mounted after another URL loaded the API does not reuse the other result', async () => {
		const onJSLoadA = vi.fn();
		render(<KinescopePlayer videoId="a" playerScriptUrl={SRC_A} onJSLoad={onJSLoadA} />);
		await tick();
		const apiA = await loadScriptBySrc(SRC_A);
		apiA.pending[0].resolve();
		await tick();
		expect(onJSLoadA).toHaveBeenCalledTimes(1);

		/* the API is present, but it is the API of another URL: B has to be requested */
		const onJSLoadB = vi.fn();
		render(<KinescopePlayer videoId="b" playerScriptUrl={SRC_B} onJSLoad={onJSLoadB} />);
		await tick();
		const sources = Array.from(scriptTags()).map(tag => (tag as HTMLScriptElement).src);
		expect(sources).toContain(SRC_B);
		expect(onJSLoadB).not.toHaveBeenCalled();

		const apiB = await loadScriptBySrc(SRC_B);
		expect(apiB.create).toHaveBeenCalledTimes(1);
		expect(apiB.create.mock.calls[0][1].url).toBe('https://kinescope.io/embed/b');
		apiB.pending[0].resolve();
		await tick();
		expect(onJSLoadB).toHaveBeenCalledTimes(1);
	});

	it('failure of one URL does not clear the in-flight state of another URL', async () => {
		const onJSLoadErrorA = vi.fn();
		render(
			<>
				<KinescopePlayer videoId="a" playerScriptUrl={SRC_A} onJSLoadError={onJSLoadErrorA} />
				<KinescopePlayer videoId="b" playerScriptUrl={SRC_B} />
			</>,
		);
		await tick();
		expect(scriptTags()).toHaveLength(2);

		/* A fails on every attempt; B is still loading and must not be requested again */
		await failScriptBySrc(SRC_A);
		await tick(DEFAULT_RETRY_DELAY);
		await failScriptBySrc(SRC_A);
		await tick(DEFAULT_RETRY_DELAY);
		await failScriptBySrc(SRC_A);
		await tick();
		expect(onJSLoadErrorA).toHaveBeenCalledTimes(1);
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()!.src).toBe(SRC_B);

		/* B still resolves its own original request and creates its player */
		const apiB = await loadScriptBySrc(SRC_B);
		expect(apiB.create).toHaveBeenCalledTimes(1);
		apiB.pending[0].resolve();
		await tick();
		expect(apiB.create).toHaveBeenCalledTimes(1);
	});

	it('after a failure the same URL can retry, other URLs keep their state', async () => {
		const onJSLoadErrorA1 = vi.fn();
		render(<KinescopePlayer videoId="a" playerScriptUrl={SRC_A} onJSLoadError={onJSLoadErrorA1} />);
		await tick();
		await failScriptBySrc(SRC_A);
		await tick(DEFAULT_RETRY_DELAY);
		await failScriptBySrc(SRC_A);
		await tick(DEFAULT_RETRY_DELAY);
		await failScriptBySrc(SRC_A);
		await tick();
		expect(onJSLoadErrorA1).toHaveBeenCalledTimes(1);
		expect(scriptTags()).toHaveLength(0);

		/* a new mount of B starts its own load */
		const onJSLoadB = vi.fn();
		render(<KinescopePlayer videoId="b" playerScriptUrl={SRC_B} onJSLoad={onJSLoadB} />);
		await tick();
		expect(scriptTags()).toHaveLength(1);
		expect(getScriptTag()!.src).toBe(SRC_B);

		/* a new mount of A retries A and does not touch B */
		const onInitA2 = vi.fn();
		render(<KinescopePlayer videoId="a2" playerScriptUrl={SRC_A} onInit={onInitA2} />);
		await tick();
		expect(scriptTags()).toHaveLength(2);

		const apiA2 = await loadScriptBySrc(SRC_A);
		expect(apiA2.create).toHaveBeenCalledTimes(1);
		apiA2.pending[0].resolve();
		await tick();
		expect(onInitA2).toHaveBeenCalledTimes(1);
		expect(onJSLoadB).not.toHaveBeenCalled();

		const apiB = await loadScriptBySrc(SRC_B);
		expect(apiB.create).toHaveBeenCalledTimes(1);
		apiB.pending[0].resolve();
		await tick();
		expect(onJSLoadB).toHaveBeenCalledTimes(1);
	});

	it('unmounted player gets neither onJSLoad nor onJSLoadError for its URL', async () => {
		const onJSLoad = vi.fn();
		const onJSLoadError = vi.fn();
		const {unmount} = render(
			<KinescopePlayer
				videoId="a"
				playerScriptUrl={SRC_A}
				onJSLoad={onJSLoad}
				onJSLoadError={onJSLoadError}
			/>,
		);
		await tick();
		unmount();

		const api = createMockApi();
		const tag = getScriptTag()!;
		await act(async () => {
			(window as any).Kinescope = {IframePlayer: api.IframePlayer};
			tag.dispatchEvent(new Event('load'));
		});
		await tick();
		expect(onJSLoad).not.toHaveBeenCalled();
		expect(onJSLoadError).not.toHaveBeenCalled();

		/* failure of an unmounted Loader's URL is silent as well */
		const {unmount: unmount2} = render(
			<KinescopePlayer videoId="b" playerScriptUrl={SRC_B} onJSLoadError={onJSLoadError} />,
		);
		await tick();
		unmount2();
		await failScriptBySrc(SRC_B);
		await tick(DEFAULT_RETRY_DELAY);
		await failScriptBySrc(SRC_B);
		await tick(DEFAULT_RETRY_DELAY);
		await failScriptBySrc(SRC_B);
		await tick();
		expect(onJSLoadError).not.toHaveBeenCalled();
	});
});
