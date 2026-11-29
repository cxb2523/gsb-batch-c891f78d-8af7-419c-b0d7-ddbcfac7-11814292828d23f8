import {act, create} from 'react-test-renderer';
import React from 'react';
import useManifest from '../src/hooks/use-manifest';
import {flushPromises, installManifestFetch, makeManifestJson} from './helpers';

type Snapshot = {
	loading: boolean;
	manifest: any;
};

function last(states: Snapshot[]): Snapshot {
	return states[states.length - 1]!;
}

function Harness(props: {
	videoId: string;
	referer?: string;
	drmAuthToken?: string;
	onState: (state: Snapshot) => void;
	onManifestLoadStart?: () => void;
	onManifestLoad?: (manifest: any) => void;
	onManifestError?: (error: unknown) => void;
}) {
	const {loading, manifest} = useManifest({
		videoId: props.videoId,
		referer: props.referer ?? 'https://kinescope.io',
		drmAuthToken: props.drmAuthToken ?? '',
		onManifestLoadStart: props.onManifestLoadStart,
		onManifestLoad: props.onManifestLoad,
		onManifestError: props.onManifestError,
	});
	props.onState({loading, manifest});
	return null;
}

describe('useManifest request lifecycle', () => {
	let fetchControl: ReturnType<typeof installManifestFetch>;

	beforeEach(() => {
		fetchControl = installManifestFetch();
	});

	afterEach(() => {
		fetchControl.restore();
	});

	it('loads the manifest of the current video', async () => {
		const states: Snapshot[] = [];
		let tree: any;
		await act(async () => {
			tree = create(<Harness videoId="video-1" onState={s => states.push(s)} />);
		});

		expect(last(states)).toEqual({loading: true, manifest: null});

		await act(async () => {
			fetchControl.respond(fetchControl.find('video-1'), makeManifestJson({id: 'video-1'}));
			await flushPromises();
		});

		expect(last(states).loading).toBe(false);
		expect(last(states).manifest.id).toBe('video-1');

		tree.unmount();
	});

	it('a late response of the old video does not override the new manifest', async () => {
		const states: Snapshot[] = [];
		const loaded: string[] = [];
		let tree: any;

		await act(async () => {
			tree = create(
				<Harness
					videoId="video-1"
					onState={s => states.push(s)}
					onManifestLoad={m => loaded.push(m.title)}
				/>,
			);
		});
		const firstRequest = fetchControl.find('video-1');

		await act(async () => {
			tree.update(
				<Harness
					videoId="video-2"
					onState={s => states.push(s)}
					onManifestLoad={m => loaded.push(m.title)}
				/>,
			);
		});
		const secondRequest = fetchControl.find('video-2');

		// The new request resolves first.
		await act(async () => {
			fetchControl.respond(secondRequest, makeManifestJson({id: 'video-2', title: 'Video two'}));
			await flushPromises();
		});
		expect(last(states).manifest.id).toBe('video-2');
		expect(last(states).loading).toBe(false);

		// Then the old request arrives late.
		await act(async () => {
			fetchControl.respond(firstRequest, makeManifestJson({id: 'video-1', title: 'Video one'}));
			await flushPromises();
		});

		expect(last(states).manifest.id).toBe('video-2');
		expect(last(states).loading).toBe(false);
		expect(loaded).toEqual(['Video two']);

		tree.unmount();
	});

	it('an error of a stale request neither surfaces nor breaks the new load', async () => {
		const states: Snapshot[] = [];
		const errors: unknown[] = [];
		let tree: any;

		await act(async () => {
			tree = create(
				<Harness
					videoId="video-1"
					onState={s => states.push(s)}
					onManifestError={e => errors.push(e)}
				/>,
			);
		});
		const firstRequest = fetchControl.find('video-1');

		await act(async () => {
			tree.update(
				<Harness
					videoId="video-2"
					onState={s => states.push(s)}
					onManifestError={e => errors.push(e)}
				/>,
			);
		});
		const secondRequest = fetchControl.find('video-2');

		await act(async () => {
			fetchControl.reject(firstRequest, new Error('stale failure'));
			await flushPromises();
		});
		expect(errors).toHaveLength(0);
		expect(last(states).loading).toBe(true);

		await act(async () => {
			fetchControl.respond(secondRequest, makeManifestJson({id: 'video-2'}));
			await flushPromises();
		});
		expect(last(states).manifest.id).toBe('video-2');
		expect(errors).toHaveLength(0);

		tree.unmount();
	});

	it('recovers after a failed request when the video changes', async () => {
		const states: Snapshot[] = [];
		const errors: unknown[] = [];
		const loadStart = jest.fn();
		let tree: any;

		await act(async () => {
			tree = create(
				<Harness
					videoId="video-1"
					onState={s => states.push(s)}
					onManifestError={e => errors.push(e)}
					onManifestLoadStart={loadStart}
				/>,
			);
		});

		await act(async () => {
			fetchControl.reject(fetchControl.find('video-1'), new Error('network down'));
			await flushPromises();
		});
		expect(errors).toHaveLength(1);
		expect(last(states)).toEqual({loading: false, manifest: null});

		await act(async () => {
			tree.update(
				<Harness
					videoId="video-2"
					onState={s => states.push(s)}
					onManifestError={e => errors.push(e)}
					onManifestLoadStart={loadStart}
				/>,
			);
		});
		expect(last(states)).toEqual({loading: true, manifest: null});
		expect(loadStart).toHaveBeenCalledTimes(2);

		await act(async () => {
			fetchControl.respond(fetchControl.find('video-2'), makeManifestJson({id: 'video-2'}));
			await flushPromises();
		});
		expect(last(states).loading).toBe(false);
		expect(last(states).manifest.id).toBe('video-2');

		tree.unmount();
	});

	it('a referer or drmAuthToken change starts a new request', async () => {
		let tree: any;
		const onState = () => undefined;

		await act(async () => {
			tree = create(<Harness videoId="video-1" onState={onState} />);
		});
		expect(fetchControl.requests).toHaveLength(1);

		await act(async () => {
			tree.update(<Harness videoId="video-1" referer="https://other.page" onState={onState} />);
		});
		expect(fetchControl.requests).toHaveLength(2);
		expect(fetchControl.requests[1].headers.Referer).toBe('https://other.page');

		await act(async () => {
			tree.update(
				<Harness
					videoId="video-1"
					referer="https://other.page"
					drmAuthToken="token"
					onState={onState}
				/>,
			);
		});
		expect(fetchControl.requests).toHaveLength(3);
		expect(fetchControl.requests[2].url).toContain('drmauthtoken=token');

		// Re-rendering with inline callbacks must not refetch: only the request
		// key (videoId/referer/drmAuthToken) defines a new request.
		await act(async () => {
			tree.update(
				<Harness
					videoId="video-1"
					referer="https://other.page"
					drmAuthToken="token"
					onState={onState}
					onManifestLoad={() => undefined}
				/>,
			);
		});
		expect(fetchControl.requests).toHaveLength(3);

		tree.unmount();
	});

	it('does not write state or call callbacks after unmount', async () => {
		const states: Snapshot[] = [];
		const loaded = jest.fn();
		const errored = jest.fn();
		let tree: any;

		await act(async () => {
			tree = create(
				<Harness
					videoId="video-1"
					onState={s => states.push(s)}
					onManifestLoad={loaded}
					onManifestError={errored}
				/>,
			);
		});
		const request = fetchControl.find('video-1');

		await act(async () => {
			tree.unmount();
		});
		const stateCountAfterUnmount = states.length;
		const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

		await act(async () => {
			fetchControl.respond(request, makeManifestJson({id: 'video-1'}));
			await flushPromises();
		});

		expect(loaded).not.toHaveBeenCalled();
		expect(errored).not.toHaveBeenCalled();
		expect(states.length).toBe(stateCountAfterUnmount);
		expect(consoleError).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});
});
