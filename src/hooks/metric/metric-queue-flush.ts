import uuid from 'react-native-uuid';
import {MediaTypeTypes} from '../../types';
import {getTimestamp} from './functions/getTimestamp';
import {EventLogFlushOptions, MetricQueue} from './metric-queue';
import {METRIC_OPTIONS} from './contants';
import {getClientId} from './functions/getClientId';

export type MetricMediaTypes = {
	type?: MediaTypeTypes;
	videoId?: string;
	workspaceId?: string;
	projectId?: string;
	folderId?: string;
};

type MetricQueueFlushTypes = {
	media?: MetricMediaTypes;
	queue: MetricQueue;
	externalId?: string;
};

export class MetricQueueFlush {
	timerInterval: ReturnType<typeof setInterval> = 0;

	clientId: string | undefined;
	watchingId = uuid.v4().toString();
	queue: MetricQueue;

	media: MetricMediaTypes | undefined;
	externalId?: string;

	constructor({queue, media, externalId}: MetricQueueFlushTypes) {
		this.media = media;
		this.externalId = externalId;
		this.queue = queue;
	}

	destroy = async () => {
		this.stop();
		await this.flash();
	};

	setMedia = async (media?: MetricMediaTypes) => {
		if (this.media?.videoId !== media?.videoId) {
			// Switching videos: flush the old queue with the old session/media
			// first, then start a new watching session, and only then bind the
			// new media. Events arriving while the flush is in flight stay in
			// the queue and belong to the new session.
			await this.flash();
			this.watchingId = uuid.v4().toString();
		}
		this.media = media;
	};

	setExternalId = (externalId?: string) => {
		this.externalId = externalId;
	};

	getClientId = async () => {
		if (this.clientId) {
			return this.clientId;
		}
		this.clientId = await getClientId();
		return this.clientId;
	};

	getTimestamp = (): EventLogFlushOptions['timestamp'] => {
		return {
			client: getTimestamp(),
			server: 0,
		};
	};

	getMedia = (): EventLogFlushOptions['media'] => {
		return {
			type: this.media?.type || '',
			videoID: this.media?.videoId || '',
			folderID: this.media?.folderId || '',
			projectID: this.media?.projectId || '',
			workspaceID: this.media?.workspaceId || '',
		};
	};

	start = () => {
		if (this.timerInterval) {
			return;
		}
		this.timerInterval = setInterval(() => {
			void this.flash();
		}, METRIC_OPTIONS.interval);
	};

	stop = () => {
		if (this.timerInterval) {
			clearInterval(this.timerInterval);
			this.timerInterval = 0;
		}
		// Final flush: pending events must still be delivered on stop/unmount.
		void this.flash();
	};

	flash = async () => {
		// Drain the queue and capture the session/media synchronously, before
		// awaiting the client id. Anything enqueued after this point belongs to
		// the next batch and must not be carried away by this (possibly stale)
		// session.
		const entries = this.queue.take();
		if (entries.length === 0) return;

		const media = this.getMedia();
		const watchingId = this.watchingId;
		const externalId = this.externalId ?? '';

		const session: EventLogFlushOptions['session'] = {
			iD: await this.getClientId(),
			viewID: watchingId,
			externalID: externalId,
		};

		this.queue.flush({
			url: METRIC_OPTIONS.url,
			timestamp: this.getTimestamp(),
			session: session,
			media: media,
			entries: entries,
		});
	};
}
