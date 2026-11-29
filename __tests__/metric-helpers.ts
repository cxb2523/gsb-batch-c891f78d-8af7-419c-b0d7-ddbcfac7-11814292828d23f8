import {Batch, Event} from '../src/hooks/metric/protobuf/metrics';

export type CapturedBatch = {
	url: string;
	session: Batch['session'];
	media: Batch['media'];
	events: Event[];
};

/**
 * Installs a controllable host `fetch` used by the metric queue to send
 * protobuf batches. The mock resolves immediately and records every batch, so
 * assertions are about what was *sent*, not about request timing.
 */
export function installMetricFetch() {
	const batches: CapturedBatch[] = [];
	// Whatever fetch was installed before (usually the manifest mock) handles
	// non-metric URLs, so both mocks can be active at the same time.
	const previousFetch: typeof globalThis.fetch = globalThis.fetch;

	const fetchMock = (url: string, init?: {body?: Uint8Array}) => {
		if (!url.includes('/v1/batch')) {
			return previousFetch(url, init);
		}
		const parsed = init?.body ? Batch.fromBinary(init.body as Uint8Array) : Batch.create({});
		batches.push({
			url,
			session: parsed.session,
			media: parsed.media,
			events: parsed.events ?? [],
		});
		return Promise.resolve();
	};

	(globalThis as any).fetch = jest.fn(fetchMock);

	return {
		batches,
		settleAll() {},
		restore() {
			(globalThis as any).fetch = previousFetch;
		},
	};
}
