/**
 * Per-player handover gate shared by the two paths that can move playback onto the next
 * track: the natural-end path (`PlaybackTrackEndController`) and the manual-skip path
 * (`PlaybackSkipController`).
 *
 * Why it exists: both paths advance the queue, end the old session and start a new one.
 * When they overlap — e.g. a manual skip arrives while the natural end is still waiting
 * for autoplay candidates — each path can otherwise advance the queue and start a track,
 * producing two sessions for the same transition, an ended session with no successor, or
 * a queue consumed by a skip that was then cancelled.
 *
 * The coordinator enforces one rule: at most one owner may be *committing* a handover at
 * a time. A natural end starts in the `preparing` phase (candidate lookup, related-track
 * requests) which a skip may preempt; once either path calls {@link markCommitting} it has
 * begun mutating the queue and nobody else may interleave until it releases. A skip that
 * arrives while another transition is committing waits for it to finish instead of
 * racing it.
 *
 * Tokens are generation-stamped: preemption or release invalidates every older token, so
 * a preempted natural end can cheaply check {@link isCurrent} after its awaited candidate
 * lookup and stand down without starting a second track.
 */
export type PlaybackTransitionOwner = "track-end" | "skip";
export type PlaybackTransitionPhase = "idle" | "preparing" | "committing";

export interface PlaybackTransitionToken {
	readonly owner: PlaybackTransitionOwner;
	readonly sequence: number;
}

export interface PlaybackTransitionBeginOptions {
	/** Take the handover away from a different owner that is still only preparing. */
	preempt?: boolean;
}

export class PlaybackTransitionCoordinator {
	private owner: PlaybackTransitionOwner | null = null;
	private phase: PlaybackTransitionPhase = "idle";
	private sequence = 0;
	private readonly idleWaiters = new Set<() => void>();
	private disposed = false;

	public get activeOwner(): PlaybackTransitionOwner | null {
		return this.owner;
	}

	public get activePhase(): PlaybackTransitionPhase {
		return this.phase;
	}

	public get isTransitioning(): boolean {
		return this.owner !== null;
	}

	/** Claims the handover for `owner`. Returns `null` when another transition holds it. */
	public begin(owner: PlaybackTransitionOwner, options: PlaybackTransitionBeginOptions = {}): PlaybackTransitionToken | null {
		if (this.disposed) return null;
		if (this.owner === null) return this.adopt(owner);
		if (options.preempt && this.owner !== owner && this.phase === "preparing") return this.adopt(owner);
		return null;
	}

	/**
	 * Claims the handover for a manual skip, preempting a preparing natural end. If another
	 * transition is already committing, waits (abortably) for it to release and then claims.
	 */
	public async acquireForSkip(signal: AbortSignal): Promise<PlaybackTransitionToken | null> {
		while (!this.disposed) {
			if (signal.aborted) return null;
			const token = this.begin("skip", { preempt: true });
			if (token) return token;
			await this.waitForIdle(signal);
		}
		return null;
	}

	/** True while `token` still owns the handover (it was not preempted, released or disposed). */
	public isCurrent(token: PlaybackTransitionToken | null | undefined): boolean {
		return !!token && !this.disposed && this.owner === token.owner && this.sequence === token.sequence;
	}

	/** Marks the owner as mutating playback/queue state; later skips will wait for it. */
	public markCommitting(token: PlaybackTransitionToken): boolean {
		if (!this.isCurrent(token)) return false;
		this.phase = "committing";
		return true;
	}

	/** Releases the handover. A stale token (already preempted) is a no-op. */
	public release(token: PlaybackTransitionToken | null | undefined): void {
		if (!this.isCurrent(token)) return;
		this.owner = null;
		this.phase = "idle";
		this.sequence++;
		this.notifyIdle();
	}

	/** Resolves once no transition holds the handover, or early when `signal` aborts. */
	public waitForIdle(signal: AbortSignal): Promise<void> {
		if (!this.owner || this.disposed) return Promise.resolve();
		return new Promise<void>((resolve) => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				signal.removeEventListener("abort", finish);
				this.idleWaiters.delete(finish);
				resolve();
			};
			this.idleWaiters.add(finish);
			if (signal.aborted) {
				finish();
				return;
			}
			signal.addEventListener("abort", finish, { once: true });
		});
	}

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.owner = null;
		this.phase = "idle";
		this.sequence++;
		this.notifyIdle();
	}

	private adopt(owner: PlaybackTransitionOwner): PlaybackTransitionToken {
		this.sequence++;
		this.owner = owner;
		this.phase = "preparing";
		return { owner, sequence: this.sequence };
	}

	private notifyIdle(): void {
		for (const waiter of [...this.idleWaiters]) waiter();
	}
}
