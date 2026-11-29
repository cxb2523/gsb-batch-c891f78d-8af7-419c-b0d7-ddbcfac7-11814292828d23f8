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

type SessionSnapshot = Omit<NonNullable<EventLogFlushOptions['session']>, 'iD'>;

export class MetricQueueFlush {
	timerInterval: ReturnType<typeof setInterval> = 0;

	clientId: string | undefined;
	watchingId = uuid.v4().toString();
	queue: MetricQueue;

	media: MetricMediaTypes | undefined;
	externalId?: string;

	private clientIdPromise: Promise<string> | undefined;

	constructor({queue, media, externalId}: MetricQueueFlushTypes) {
		this.media = media;
		this.externalId = externalId;
		this.queue = queue;
	}

	destroy = async () => {
		await this.stop().catch(() => {});
	};

	/**
	 * Binds the media of the manifest being played. Switching to another video
	 * starts a new watching session: the queue accumulated for the previous
	 * video is flushed with the previous watchingId/media, and only then a new
	 * watchingId is generated and the new media is bound.
	 */
	setMedia = (media?: MetricMediaTypes): Promise<void> => {
		if (this.media?.videoId === media?.videoId) {
			this.media = media;
			return Promise.resolve();
		}

		// Drain synchronously so events that arrive while the flush is being
		// prepared stay in the queue and belong to the new session.
		const flushing = this.flash().catch(() => {});
		this.watchingId = uuid.v4().toString();
		this.media = media;
		return flushing;
	};

	setExternalId = (externalId?: string) => {
		this.externalId = externalId;
	};

	getClientId = async () => {
		if (this.clientId) {
			return this.clientId;
		}
		if (!this.clientIdPromise) {
			this.clientIdPromise = getClientId()
				.then(clientId => {
					this.clientId = clientId;
					return clientId;
				})
				.catch(error => {
					// Allow a later flush to retry the lookup instead of keeping a
					// permanently rejected promise.
					this.clientIdPromise = undefined;
					throw error;
				});
		}
		return this.clientIdPromise;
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

	/**
	 * Stops the timer and performs the final flush of whatever is still queued.
	 */
	stop = async () => {
		clearInterval(this.timerInterval);
		this.timerInterval = 0;
		await this.flash().catch(() => {});
	};

	/**
	 * Detaches the current queue synchronously together with a snapshot of the
	 * session/media it belongs to, so that both are frozen even though the
	 * actual request is sent asynchronously.
	 */
	flash = (): Promise<void> => {
		const entries = this.queue.drain();
		if (entries.length === 0) {
			return Promise.resolve();
		}

		const session: SessionSnapshot = {
			viewID: this.watchingId,
			externalID: this.externalId ?? '',
		};
		const media = this.getMedia();
		const timestamp = this.getTimestamp();

		return this.send(entries, session, media, timestamp);
	};

	private send = async (
		entries: Parameters<MetricQueue['send']>[0],
		session: SessionSnapshot,
		media: EventLogFlushOptions['media'],
		timestamp: EventLogFlushOptions['timestamp'],
	) => {
		const iD = await this.getClientId();

		this.queue.send(entries, {
			url: METRIC_OPTIONS.url,
			timestamp: timestamp,
			session: {
				iD,
				...session,
			},
			media: media,
		});
	};
}
