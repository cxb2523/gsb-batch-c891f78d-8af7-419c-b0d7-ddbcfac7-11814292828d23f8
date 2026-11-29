import type { Bus } from "../structures/Bus";
import type { PlayerMessageContext, Track } from "../types";
import type { PlaybackSkipControllerOptions } from "../types";
import type { PlaybackSession } from "../structures/PlaybackSession";
import { toError } from "../utils/errors";
import { queryPlaybackSession } from "../structures/PlaybackSession";
import {
	BUS_EVENT,
	CONTROLLER_RPC,
	PLAYER_QUERY,
	PLAYER_RPC,
	type TtsSkipRequest,
	type TtsSkipResponse,
} from "../structures/BusContract";
import type { PlaybackTransitionCoordinator, PlaybackTransitionToken } from "./PlaybackTransitionCoordinator";

/**
 * Owns manual skip and its autoplay/queue fallback workflow. Talks to sibling
 * playback controllers only through Bus queries/RPCs — never by holding
 * a direct reference to them.
 *
 * A skip is the second half of the playback handover (the first is a natural end in
 * `PlaybackTrackEndController`). It claims the shared {@link PlaybackTransitionCoordinator}
 * before touching playback: a preparing natural end is preempted, while one that already
 * started committing is awaited rather than raced.
 *
 * The work is split into an abortable PREPARE phase and an uninterrupted COMMIT phase:
 * - PREPARE resolves the next candidate without mutating the queue (the queue head that
 *   would survive the skip, otherwise an autoplay candidate). Cancelling here returns
 *   `false` and leaves both the queue and the current session exactly as they were.
 * - COMMIT advances the queue, marks the old session ended, then starts the new one — in that
 *   fixed order, with no cancellation checks, so a late user cancel can no longer strand the
 *   player between an ended session and a missing successor.
 */
export class PlaybackSkipController {
	private readonly bus: Bus;
	private readonly playerId: string;
	private readonly nextThroughBus: PlaybackSkipControllerOptions["nextThroughBus"];
	private readonly stopPlayback: PlaybackSkipControllerOptions["stopPlayback"];
	private readonly publishState: PlaybackSkipControllerOptions["publishState"];
	private readonly setWaitingForQueue: PlaybackSkipControllerOptions["setWaitingForQueue"];
	private readonly transitionCoordinator?: PlaybackTransitionCoordinator;
	private readonly lifecycleSignal?: AbortSignal;

	public constructor(options: PlaybackSkipControllerOptions & { playerId: string }) {
		this.bus = options.bus;
		this.playerId = options.playerId;
		this.nextThroughBus = options.nextThroughBus;
		this.stopPlayback = options.stopPlayback;
		this.publishState = options.publishState;
		this.setWaitingForQueue = options.setWaitingForQueue;
		this.transitionCoordinator = options.transitionCoordinator;
		this.lifecycleSignal = options.lifecycleSignal;
	}

	public async skip(context: PlayerMessageContext, index?: number): Promise<boolean> {
		if (context.signal.aborted) {
			return false;
		}

		try {
			// Cancellation is handled inside `doSkip` up to the commit point; after commit the
			// handover completes, so a late abort must not report a completed skip as failed.
			return await this.doSkip(context, index);
		} catch (error) {
			this.bus.event(this.playerId, {
				type: BUS_EVENT.streamError,
				error: toError(error),
				track: queryPlaybackSession(this.bus, this.playerId)?.track ?? null,
			});
			return false;
		}
	}

	private async doSkip(context: PlayerMessageContext, index?: number): Promise<boolean> {
		if (context.signal.aborted) return false;

		// 1. If an utterance is actively playing, preparing, or queued for TTS,
		// invoking skip must skip that TTS utterance without affecting underlying music.
		if (typeof index !== "number" && this.bus.hasRpc(CONTROLLER_RPC.ttsSkip)) {
			try {
				const ttsResult = await this.bus.requestRpc<TtsSkipRequest, TtsSkipResponse>(
					this.playerId,
					CONTROLLER_RPC.ttsSkip,
					{},
					{ signal: context.signal },
				);
				if (ttsResult?.skipped) {
					return true;
				}
			} catch (error) {
				if (context.signal.aborted) return false;
				// If ttsSkip failed unexpectedly, proceed only if TTS is genuinely inactive
				const ttsActive = Boolean(this.bus.querySync(this.playerId, PLAYER_QUERY.ttsIsActive));
				if (ttsActive) {
					return true;
				}
			}
		}

		if (context.signal.aborted) return false;

		const oldSession = queryPlaybackSession(this.bus, this.playerId);
		const from = oldSession?.track ?? null;
		if (oldSession && context.sessionId && oldSession.sessionId !== context.sessionId) return false;

		// 2. Claim the shared handover. This preempts a natural end that is still preparing its
		// autoplay candidates and waits for one that already started committing.
		const coordinator = this.transitionCoordinator;
		const token = coordinator ? await coordinator.acquireForSkip(context.signal) : null;
		if (coordinator && (!token || context.signal.aborted)) {
			coordinator.release(token);
			return false;
		}

		this.bus.requestRpcSync(this.playerId, CONTROLLER_RPC.playbackTransitionLock, { active: true });
		try {
			// ---- PREPARE PHASE: abortable, no queue/session mutation -------------------------
			if (context.signal.aborted) return false;
			if (oldSession?.isActive()) {
				const transition = this.bus.querySync(this.playerId, PLAYER_QUERY.transitionSettings) as
					{ enabled?: boolean } | undefined;
				if (transition?.enabled) {
					try {
						await this.bus.requestRpc(this.playerId, PLAYER_RPC.transitionFadeOutCurrent, undefined);
					} catch (error) {
						this.bus.event(this.playerId, {
							type: BUS_EVENT.streamError,
							error: toError(error),
							track: oldSession.track,
						});
					}
				}
			}
			if (context.signal.aborted) return false;

			const autoPlay = Boolean(this.bus.querySync(this.playerId, PLAYER_QUERY.queueAutoPlay));
			const remaining = this.peekRemaining(index);
			let preparedCandidate: Track | null = null;
			let candidateResolved = false;
			if (!remaining.length && autoPlay && oldSession) {
				// After a natural end nothing may be playing (autoplay found nothing / failed): the old
				// session is "ended" and Next must still reach autoplay instead of silently ending again.
				preparedCandidate = await this.resolveAutoplayCandidate(oldSession, context);
				candidateResolved = true;
				if (context.signal.aborted) return false;
			}

			// Last cancellation check before the point of no return.
			if (context.signal.aborted) return false;
			if (coordinator && !coordinator.markCommitting(token!)) return false;

			// ---- COMMIT PHASE: queue advance -> markEnded -> start, in that order -------------
			// After commit a user cancel no longer aborts the handover; only player teardown does.
			const commitSignal = this.lifecycleSignal ?? context.signal;
			const commitContext: PlayerMessageContext =
				commitSignal === context.signal ? context : { ...context, signal: commitSignal };

			if (typeof index === "number" && index >= 0) {
				for (let i = 0; i < index; i++) {
					this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueRemove, { index: 0 });
				}
			}

			let next = await this.nextThroughBus(true, commitContext);
			if (commitSignal.aborted) return false; // nextThroughBus restored the queue on abort

			if (!next && autoPlay && oldSession) {
				next =
					candidateResolved && remaining.length === 0 ?
						preparedCandidate
					:	await this.resolveAutoplayCandidate(oldSession, commitContext);
				if (commitSignal.aborted) return false;
			}

			if (oldSession?.isActive()) {
				this.bus.event(this.playerId, { type: BUS_EVENT.trackEnd, session: oldSession.snapshot() });
				oldSession.markEnded();
			}
			if (!next) {
				await this.stopPlayback(commitSignal);
				this.publishState();
				this.setWaitingForQueue(true);
				this.bus.event(this.playerId, { type: BUS_EVENT.queueEnd });
				return true;
			}
			this.setWaitingForQueue(false);
			try {
				await this.bus.requestRpc(this.playerId, CONTROLLER_RPC.playbackStart, { track: next, context: commitContext, from });
			} catch (error) {
				// The queue was already advanced; leave the player waiting so a later queue change retries.
				this.setWaitingForQueue(true);
				throw error;
			}
			return true;
		} finally {
			if (!this.bus.isDisposed) {
				this.bus.requestRpcSync(this.playerId, CONTROLLER_RPC.playbackTransitionLock, { active: false });
			}
			coordinator?.release(token);
		}
	}

	/** Queue entries left after an index-skip would have removed the leading tracks. */
	private peekRemaining(index?: number): Track[] {
		const snapshot = (this.bus.querySync(this.playerId, PLAYER_QUERY.queue) as Track[] | null) ?? [];
		const drop = typeof index === "number" && index > 0 ? Math.min(index, snapshot.length) : 0;
		return drop ? snapshot.slice(drop) : snapshot;
	}

	private async resolveAutoplayCandidate(session: PlaybackSession, context: PlayerMessageContext): Promise<Track | null> {
		const candidate = await this.bus.requestRpc<
			{ session: PlaybackSession; context: PlayerMessageContext; allowEnded?: boolean },
			Track | null
		>(this.playerId, CONTROLLER_RPC.playbackPrepareAutoplay, {
			session,
			context,
			allowEnded: session.status === "ended",
		});
		if (context.signal.aborted) return null;
		if (candidate) this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueWillNext, { track: null });
		return candidate ?? null;
	}
}
