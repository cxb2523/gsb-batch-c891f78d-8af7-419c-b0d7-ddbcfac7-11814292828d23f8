export type ScriptLoadOptions = {
	/** Script URL. */
	src: string;
	/** `id` attribute of the `<script>` tag. */
	id: string;
	/** Extra attempts after the first failed one. */
	retries?: number;
	/** Pause between attempts, ms. */
	retryDelay?: number;
	/**
	 * How long to wait for `load`/`error` of a `<script>` tag, ms: a stalled request
	 * (no answer from the server, captive portal) fails the attempt instead of hanging.
	 * The same timeout is used for a tag inserted by someone else.
	 */
	timeout?: number;
};

export const DEFAULT_RETRIES = 2;
export const DEFAULT_RETRY_DELAY = 1000;
export const DEFAULT_TIMEOUT = 15000;

/**
 * Loading state is shared by every player on the page and kept separately per script URL.
 * - `Map<src, Promise>`: concurrent mounts with the same URL wait for one request and get
 *   the same result; the promise of a successful load is kept for the later mounts;
 * - `shared.get(src)` is absent while nothing is loading (or after a failure) for that URL,
 *   so the next mount with the same URL starts a new load without reloading the page;
 * - a URL never reuses the result of another URL and never clears the entry of another URL.
 */
const shared = new Map<string, Promise<void>>();

/**
 * URL of the script that loaded the API; `null` before any load and when the API was
 * loaded by a script inserted outside this module. Tells whether the API being present
 * satisfies a request for a particular URL or only for another one.
 */
let loadedSrc: string | null = null;

/**
 * `<script>` tags inserted by this module. Several URLs can be loading at once and their
 * tags share the same `id`, so the tags are tracked to never wait for or remove a tag
 * owned by another URL as if it were a foreign one.
 */
let ownScripts = new WeakSet<HTMLScriptElement>();

function isApiLoaded(): boolean {
	return !!window.Kinescope?.IframePlayer;
}

/** The API is present and was not loaded by a script of another URL. */
function isApiLoadedFor(src: string): boolean {
	return isApiLoaded() && (loadedSrc === null || loadedSrc === src);
}

/**
 * A tag with our `id` that was inserted outside this module. Our own tags are skipped:
 * they belong to a load already tracked by `shared` / started by this module.
 */
function findForeignScript(id: string): Element | null {
	const elements = document.querySelectorAll(`#${id}`);
	for (let i = 0; i < elements.length; i++) {
		if (!ownScripts.has(elements[i] as HTMLScriptElement)) {
			return elements[i];
		}
	}
	return null;
}

function removeOwnScript(script: HTMLScriptElement) {
	script.remove();
	ownScripts.delete(script);
}

function delay(ms: number) {
	return new Promise<void>(resolve => setTimeout(resolve, ms));
}

/** Resolves on `load`, rejects on `error` or after `timeout` ms (when `timeout` > 0). */
function waitForScript(script: HTMLScriptElement, timeout = 0): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const cleanup = () => {
			script.removeEventListener('load', onLoad);
			script.removeEventListener('error', onError);
			timer !== undefined && clearTimeout(timer);
		};
		const onLoad = () => {
			cleanup();
			resolve();
		};
		const onError = (e: Event) => {
			cleanup();
			reject(e);
		};
		script.addEventListener('load', onLoad);
		script.addEventListener('error', onError);
		if (timeout > 0) {
			timer = setTimeout(() => {
				cleanup();
				reject(new Error(`Kinescope Player: script "${script.src}" load timeout (${timeout} ms).`));
			}, timeout);
		}
	});
}

function apiNotFoundError(src: string) {
	return new Error(`Kinescope Player: script "${src}" loaded, but IframePlayer API is not found.`);
}

async function loadOnce({src, id, timeout = DEFAULT_TIMEOUT}: ScriptLoadOptions): Promise<void> {
	if (isApiLoadedFor(src)) {
		return;
	}

	/*
	 * A tag with our id, but not inserted by this module. There is no way to know
	 * whether it is still loading or has already failed, so wait for `load`/`error`
	 * with a timeout and remove it only after an error or timeout: removing a tag
	 * that is still loading would load the script twice.
	 * Tags inserted by this module for other URLs are skipped: they are tracked by
	 * their own entry in `shared` and must not be treated as foreign.
	 */
	const foreign = findForeignScript(id);
	if (foreign) {
		if (foreign instanceof HTMLScriptElement) {
			try {
				await waitForScript(foreign, timeout);
			} catch {
				// handled below: the tag is removed and the script is loaded again
			}
			if (isApiLoaded()) {
				/* It is unknown which URL loaded the API, so no URL claims it. */
				return;
			}
		}
		foreign.remove();
	}

	const script = document.createElement('script');
	script.id = id;
	script.src = src;
	/*
	 * After a timeout the tag is removed and the next attempt inserts a new one. If the stalled
	 * request still completes, the script may run twice; IFrame API handles this (the later copy
	 * replaces the earlier one), and a next attempt that finds the API loaded does nothing.
	 */
	const loaded = waitForScript(script, timeout);
	ownScripts.add(script);
	document.body.appendChild(script);
	try {
		await loaded;
	} catch (e) {
		removeOwnScript(script);
		throw e;
	}
	if (!isApiLoaded()) {
		removeOwnScript(script);
		throw apiNotFoundError(src);
	}
	loadedSrc = src;
}

function loadWithRetries(options: ScriptLoadOptions, attempt = 0): Promise<void> {
	const {retries = DEFAULT_RETRIES, retryDelay = DEFAULT_RETRY_DELAY} = options;
	return loadOnce(options).catch(e => {
		if (attempt >= retries) {
			throw e;
		}
		return delay(retryDelay).then(() => loadWithRetries(options, attempt + 1));
	});
}

/**
 * Loads Kinescope IFrame API per script URL.
 * Concurrent callers with the same URL share one promise, so every waiting player gets
 * either the same success or the same error; a URL never reuses the result of another URL.
 * After a failure only the entry of the failed URL is reset, so the next mount with that
 * URL loads the script again while loads of other URLs stay untouched.
 */
export function loadIframeApi(options: ScriptLoadOptions): Promise<void> {
	const {src} = options;
	if (isApiLoadedFor(src)) {
		return Promise.resolve();
	}

	const current = shared.get(src);
	if (current) {
		return current;
	}

	const pending = loadWithRetries(options).catch(e => {
		if (shared.get(src) === pending) {
			shared.delete(src);
		}
		throw e;
	});
	shared.set(src, pending);
	return pending;
}

/** @internal For tests only. */
export function resetIframeApiLoader() {
	shared.clear();
	loadedSrc = null;
	ownScripts = new WeakSet<HTMLScriptElement>();
}
