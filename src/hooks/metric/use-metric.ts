import {useEffect, useState} from 'react';
import {MetricClass} from './metric-class';
import {MetricMediaTypes, MetricQueueFlush} from './metric-queue-flush';
import {MetricQueue} from './metric-queue';

type CreateMetricTypes = {
	paused: boolean;
	volume: number;
	muted: boolean;
	rate: number;

	media?: MetricMediaTypes;
	externalId?: string;
};

function createMetric({media, externalId, paused, volume, muted, rate}: CreateMetricTypes) {
	const queue = new MetricQueue();
	const queueFlush = new MetricQueueFlush({queue: queue, media, externalId});
	const metric = new MetricClass(queue, {paused, volume, muted, rate});

	return {
		metric: metric,
		queueFlush: queueFlush,
	};
}

export default function useMetric({
	media,
	externalId,
	paused,
	volume,
	muted,
	rate,
}: CreateMetricTypes) {
	const [{metric, queueFlush}] = useState<{metric: MetricClass; queueFlush: MetricQueueFlush}>(
		createMetric({media, externalId, paused, volume, muted, rate}),
	);

	useEffect(() => {
		queueFlush.start();

		return () => {
			metric.destroy();
			void queueFlush.destroy();
		};
		// Timer lifecycle is tied to the hook instance, not to individual videos.
		// Switching videos is handled by setMedia, which flushes and rotates the
		// watching session while the interval keeps running.
	}, []);

	useEffect(() => {
		// Stop the playback bookkeeping of the previous video as soon as the
		// bound media changes (including the transient "no manifest" state while
		// the next video is loading). A new watching session is only started
		// once the new manifest provides a videoId, so a switch produces exactly
		// one flush + session rotation.
		metric.onMediaChange();
		if (media?.videoId) {
			void queueFlush.setMedia(media);
		}
	}, [media?.videoId]);

	useEffect(() => {
		queueFlush && queueFlush.setExternalId(externalId);
	}, [externalId]);

	useEffect(() => {
		metric && metric.setVolume(volume);
	}, [volume]);

	useEffect(() => {
		metric && metric.setPaused(paused);
	}, [paused]);

	useEffect(() => {
		metric && metric.setVolume(volume);
	}, [volume]);

	useEffect(() => {
		metric && metric.setRate(rate);
	}, [rate]);

	useEffect(() => {
		metric && metric.setMuted(muted);
	}, [muted]);

	return {
		onMetricLoadStart: metric.onLoadStart,
		onMetricLoad: metric.onLoad,
		onMetricSeek: metric.onSeek,
		onMetricProgress: metric.onProgress,
		onMetricEnd: metric.onEnd,
		onMetricEnterFullScreen: metric.onEnterFullScreen,
		onMetricExitFullScreen: metric.onExitFullScreen,
		onMetricError: metric.onError,
	};
}
