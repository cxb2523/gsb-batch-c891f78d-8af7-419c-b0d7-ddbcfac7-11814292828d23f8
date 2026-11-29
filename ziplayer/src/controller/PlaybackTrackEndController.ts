import { createPlayerRequestId } from "../structures/Bus";
import type { PlayerMessageContext, PlaybackSessionSnapshot, Track } from "../types";
import type { Bus } from "../structures/Bus";
import type { PlaybackTrackEndControllerOptions } from "../types";
import { PlayerActionPriority } from "../types";
import { BUS_EVENT, CONTROLLER_RPC, PLAYER_QUERY, PLAYER_RPC } from "../structures/BusContract";
import { reportStreamError } from "./reportStreamError";
import { queryPlaybackSession } from "../structures/PlaybackSession";
import type { PlaybackTransitionCoordinator, PlaybackTransitionToken } from "./PlaybackTransitionCoordinator";

/**
 * Owns TRACK_END, queue refill, autoplay fallback, and queue-end transitions.
 * Talks to sibling playback controllers only through Bus queries/RPCs —
 * never by holding a direct reference to them.
 *
 * Natural end is one half of the playback handover. The other half is a manual skip
 * (`PlaybackSkipController`); both claim the shared {@link PlaybackTransitionCoordinator}
 * so their queue-advance / markEnded / start sequences can never interleave. A natural end
 * claims the handover in the "preparing" phase (candidate lookup) and only starts moving the
 * queue after {@link PlaybackTransitionCoordinator.markCommitting}. If a skip preempts it
 * during preparation the token goes stale, and the resumed lookup stands down instead of
 * starting a second track.
 *
 * Per-player controller instance held by the shared `PlaybackOrchestrator` state for
 * `playerId`. Registers no RPC of its own: `playback.transitionLock` is registered once in
 * the orchestrator and routed by `ctx.playerId`.
 */
export class PlaybackTrackEndController {
	private readonly playerId: string;
	private readonly bus: Bus;
	private readonly nextThroughBus: PlaybackTrackEndControllerOptions["nextThroughBus"];
	private readonly stopPlayback: PlaybackTrackEndControllerOptions["stopPlayback"];
	private readonly publishState: PlaybackTrackEndControllerOptions["publishState"];
	private readonly queueSnapshot: PlaybackTrackEndControllerOptions["queueSnapshot"];
	private readonly lifecycleSignal: AbortSignal;
	private readonly transitionCoordinator?: PlaybackTransitionCoordinator;
	private trackEndTransition = false;
	private waitingForQueue = false;
	private queueStartPromise: Promise<void> | null = null;
	private queueStartGeneration = 0;

	public constructor(playerId: string, options: PlaybackTrackEndControllerOptions) {
		this.playerId = playerId;
		this.bus = options.bus;
		this.nextThroughBus = options.nextThroughBus;
		this.stopPlayback = options.stopPlayback;
		this.publishState = options.publishState;
		this.queueSnapshot = options.queueSnapshot;
		this.lifecycleSignal = options.lifecycleSignal;
		this.transitionCoordinator = options.transitionCoordinator;
	}

	public get isTransitioning(): boolean {
		return this.transitionCoordinator ? this.transitionCoordinator.isTransitioning : this.trackEndTransition;
	}
	public get isWaitingForQueue(): boolean {
		return this.waitingForQueue;
	}

	public onQueueEnd(): void {
		if (!this.lifecycleSignal.aborted) this.waitingForQueue = true;
	}

	public setWaitingForQueue(waiting: boolean): void {
		if (!this.lifecycleSignal.aborted) this.waitingForQueue = waiting;
	}

	/**
	 * Compatibility hook for the `playbackTransitionLock` RPC. With a shared coordinator the
	 * lock state is owned by it (it covers both owners), so the local mirror is only used by
	 * standalone controller instances that were constructed without one.
	 */
	public setTrackEndTransition(active: boolean): void {
		if (this.transitionCoordinator) return;
		if (!this.lifecycleSignal.aborted) this.trackEndTransition = active;
	}

	public async waitForQueue(signal: AbortSignal): Promise<void> {
		const queueStartPromise = this.queueStartPromise;
		if (!queueStartPromise) return;
		await new Promise<void>((resolve) => {
			const finish = () => {
				signal.removeEventListener("abort", finish);
				this.lifecycleSignal.removeEventListener("abort", finish);
				resolve();
			};
			if (signal.aborted || this.lifecycleSignal.aborted) {
				finish();
				return;
			}
			signal.addEventListener("abort", finish, { once: true });
			this.lifecycleSignal.addEventListener("abort", finish, { once: true });
			void queueStartPromise.then(finish, finish);
		});
	}

	public onQueueChanged(): void {
		if (this.lifecycleSignal.aborted || !this.waitingForQueue || this.trackEndTransition || this.queueStartPromise) return;
		if (this.transitionCoordinator?.isTransitioning) return;
		if (!this.queueSnapshot().length) return;
		const generation = ++this.queueStartGeneration;
		this.queueStartPromise = this.startQueuedTrackAfterEnd()
			.catch((error) =>
				reportStreamError(this.bus, this.playerId, queryPlaybackSession(this.bus, this.playerId)?.track ?? null, error),
			)
			.finally(() => {
				if (generation === this.queueStartGeneration) this.queueStartPromise = null;
			});
	}

	public async onTrackEnd(snapshot: PlaybackSessionSnapshot): Promise<void> {
		const current = queryPlaybackSession(this.bus, this.playerId);
		if (!current || current.id !== snapshot.id || current.status === "ended" || current.status === "stopped") return;
		if (this.trackEndTransition) return;
		if (this.transitionCoordinator?.isTransitioning) return;

		// A skip may take the handover away during preparation (before this path commits) and
		// then be cancelled itself, leaving the session ended but unreplaced. Wait for the other
		// owner, then retry; if it did commit, the session-id guard below ends the retry because
		// `snapshot` is no longer current. `trackEndTransition` stays set across the wait so a
		// duplicate TRACK_END cannot open a second concurrent attempt.
		this.trackEndTransition = true;
		try {
			while (!this.lifecycleSignal.aborted) {
				if (this.transitionCoordinator?.isTransitioning) return;
				const token = this.beginTransition("track-end");
				if (this.transitionCoordinator && !token) return;
				let outcome: "done" | "preempted";
				try {
					outcome = await this.runTrackEnd(snapshot, token);
				} finally {
					this.endTransition(token);
				}
				if (outcome !== "preempted") return;
				if (this.transitionCoordinator) await this.transitionCoordinator.waitForIdle(this.lifecycleSignal);
			}
		} finally {
			this.trackEndTransition = false;
		}
	}

	/** Runs one natural-end attempt; returns whether the handover was preempted before commit. */
	private async runTrackEnd(
		snapshot: PlaybackSessionSnapshot,
		token: PlaybackTransitionToken | null,
	): Promise<"done" | "preempted"> {
		const current = queryPlaybackSession(this.bus, this.playerId);
		if (!current || current.id !== snapshot.id || current.status === "ended" || current.status === "stopped") return "done";
		if (!current.isActive()) return "done";
		const from = current.track;
		const endedSession = current;
		const context = this.createContext("PlaybackTrackEndController:track-end");

		const loopMode = this.bus.querySync(this.playerId, PLAYER_QUERY.queueLoop);
		let next: Track | null = null;
		let relatedTracks: Track[] = (this.bus.querySync(this.playerId, PLAYER_QUERY.relatedTracks) as Track[] | null) ?? [];
		let isFromQueueOrLoop = false;

		if (loopMode === "track") {
			next = endedSession.track;
			isFromQueueOrLoop = true;
		} else {
			const queueSnapshot = this.queueSnapshot();
			if (queueSnapshot.length > 0) {
				next = queueSnapshot[0];
				isFromQueueOrLoop = true;
			} else if (loopMode === "queue") {
				const history = (this.bus.querySync(this.playerId, PLAYER_QUERY.previousTracks) as Track[] | null) ?? [];
				next = history[0] ?? endedSession.track;
				isFromQueueOrLoop = true;
			} else {
				// Queue is empty -> generateRelated()
				const previousTracks = (this.bus.querySync(this.playerId, PLAYER_QUERY.previousTracks) as Track[] | null) ?? [];
				const source = previousTracks.at(-1) ?? endedSession.track;
				try {
					relatedTracks = await this.bus.requestRpc<{ track?: Track | null }, Track[]>(
						this.playerId,
						CONTROLLER_RPC.playbackCreateRelatedTracks,
						{
							track: source,
						},
					);
				} catch (error) {
					reportStreamError(this.bus, this.playerId, from, error);
					relatedTracks = [];
				}
				relatedTracks = relatedTracks ?? [];
				next = relatedTracks[0] ?? null;
				isFromQueueOrLoop = false;
			}
		}

		// A manual skip may have taken over while related tracks were being fetched: it already
		// started (or is starting) the next track, so starting another one here would skip twice.
		if (!current.isActive() || this.lifecycleSignal.aborted) return "done";
		if (!this.isTransitionOwner(token)) return "preempted";

		// Emit willNext
		this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueWillNext, { track: next });

		// Emit willPlay
		if (next) {
			this.bus.event(this.playerId, {
				type: BUS_EVENT.willPlay,
				track: next,
				relatedTracks,
				upcomingTracks: this.queueSnapshot(),
			});
		}

		// Actually start next?
		if (isFromQueueOrLoop) {
			if (!this.markCommitting(token)) return "preempted";
			const queueNext = await this.nextThroughBus(false, context);
			if (queueNext) {
				endedSession.markEnded();
				try {
					await this.bus.requestRpc(this.playerId, CONTROLLER_RPC.playbackStart, { track: queueNext, context, from });
					this.waitingForQueue = false;
				} catch (error) {
					this.waitingForQueue = true;
					throw error;
				}
				return "done";
			}
		} else {
			const autoPlay = Boolean(this.bus.querySync(this.playerId, PLAYER_QUERY.queueAutoPlay));
			if (autoPlay && next) {
				if (!this.markCommitting(token)) return "preempted";
				endedSession.markEnded();
				this.bus.requestRpcSync(this.playerId, PLAYER_RPC.queueWillNext, { track: null });
				try {
					await this.bus.requestRpc(this.playerId, CONTROLLER_RPC.playbackStart, { track: next, context, from });
					this.waitingForQueue = false;
				} catch (error) {
					this.waitingForQueue = true;
					throw error;
				}
				return "done";
			}
		}

		// autoPlay=false or no next candidate -> stop here
		const finalSession = queryPlaybackSession(this.bus, this.playerId);
		if (!finalSession || finalSession.id !== snapshot.id || !finalSession.isActive()) return "done";
		if (!this.markCommitting(token)) return "preempted";
		endedSession.markEnded();
		await this.stopPlayback(context.signal);
		this.publishState();
		this.waitingForQueue = true;
		this.bus.event(this.playerId, { type: BUS_EVENT.queueEnd });
		return "done";
	}

	public dispose(): void {
		this.queueStartGeneration++;
		this.queueStartPromise = null;
		this.trackEndTransition = false;
		this.waitingForQueue = false;
	}

	private async startQueuedTrackAfterEnd(): Promise<void> {
		if (this.lifecycleSignal.aborted || !this.waitingForQueue || this.trackEndTransition || !this.queueSnapshot().length) return;
		const token = this.beginTransition("track-end");
		if (this.transitionCoordinator && !token) return;
		this.trackEndTransition = true;
		try {
			if (!this.markCommitting(token)) return;
			const from = queryPlaybackSession(this.bus, this.playerId)?.track ?? null;
			const context = this.createContext("PlaybackTrackEndController:queue-refill");
			const next = await this.nextThroughBus(false, context);
			if (!next || context.signal.aborted) return;
			await this.bus.requestRpc(this.playerId, CONTROLLER_RPC.playbackStart, { track: next, context, from });
			this.waitingForQueue = false;
		} finally {
			this.trackEndTransition = false;
			this.endTransition(token);
		}
	}

	/** Claims the shared handover (when present) and returns its token, or `null`. */
	private beginTransition(owner: "track-end"): PlaybackTransitionToken | null {
		return this.transitionCoordinator?.begin(owner) ?? null;
	}

	private markCommitting(token: PlaybackTransitionToken | null): boolean {
		if (!this.transitionCoordinator) return true;
		return !!token && this.transitionCoordinator.markCommitting(token);
	}

	private isTransitionOwner(token: PlaybackTransitionToken | null): boolean {
		if (!this.transitionCoordinator) return true;
		return !!token && this.transitionCoordinator.isCurrent(token);
	}

	private endTransition(token: PlaybackTransitionToken | null): void {
		this.transitionCoordinator?.release(token);
	}

	private createContext(source: string): PlayerMessageContext {
		return {
			playerId: this.playerId,
			requestId: createPlayerRequestId(),
			source,
			signal: this.lifecycleSignal,
			timestamp: Date.now(),
			priority: PlayerActionPriority.NORMAL,
		};
	}
}
