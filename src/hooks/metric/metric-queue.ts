import {Batch, Event, Error, TechSpecs} from './protobuf/metrics';
import techSpecs from './tech-specs';
import {videoVersion} from './contants';
import {fetch} from 'react-native-fetch-api';

export type EventLogPlaybackEvent = Event;
export type EventLogErrorEvent = Error;

export type EventLogEntry =
	| {readonly type: 'playback'; readonly data: EventLogPlaybackEvent}
	| {readonly type: 'error'; readonly data: EventLogErrorEvent};

export interface EventLogFlushOptions
	extends Pick<Batch, 'session' | 'media'>,
		Pick<TechSpecs, 'timestamp'> {
	readonly url: string;
	readonly entries: EventLogEntry[];
}

export class MetricQueue {
	queue = new Set<EventLogEntry>();

	add = (event: EventLogEntry) => {
		this.queue.add(event);
	};

	/**
	 * Synchronously drains the queue. Must be called before any async work
	 * (session/client-id resolution, network), so events that arrive while a
	 * batch is being prepared stay in the queue and are never attached to a
	 * batch of a stale session/media.
	 */
	take = (): EventLogEntry[] => {
		const entries = Array.from(this.queue);
		this.queue.clear();
		return entries;
	};

	flush = ({url, session, media, timestamp, entries}: EventLogFlushOptions) => {
		if (entries.length === 0) return;

		const performance: Batch['performance'] = [];
		const events: Batch['events'] = [];
		const errors: Batch['errors'] = [];

		entries.forEach(entry => {
			if (entry.type === 'playback') {
				events.push(entry.data);
			} else if (entry.type === 'error') {
				errors.push(entry.data);
			}
		});

		const batchMessage = Batch.create({
			player: {version: videoVersion},
			session,
			media,
			techSpecs: {...techSpecs, timestamp},
			performance,
			events,
			errors,
		});
		const batchData = Batch.toBinary(batchMessage);

		fetch(url, {body: batchData, method: 'POST', keepalive: true}).catch(() => {});
	};
}
