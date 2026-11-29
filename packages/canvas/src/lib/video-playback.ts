/**
 * Local-only playback bookkeeping shared by a video node and its focus view.
 *
 * Playback position is UI state: it never enters the Yjs document or the server
 * command protocol. Positions are keyed by React Flow node id so a node can
 * hand its position to the focus player and take it back when focus closes.
 *
 * `VideoPlaybackController` holds the whole handoff as plain logic so it can be
 * exercised by `node --test` without a DOM; the React hooks are thin adapters
 * over it. Elements only need the structural slices below, which real
 * `HTMLVideoElement`s satisfy.
 */

/** The slice of a media element these helpers need. */
export interface PlaybackSource {
  currentTime: number
  duration?: number
}

/** The slice of a media element needed to stop it and drop its network source. */
export interface PlaybackElement extends PlaybackSource {
  pause(): void
  removeAttribute(name: string): void
  load?(): void
}

/** Must match the `node.id` React Flow assigns. */
export type NodeId = string | null | undefined

/** Clamp arbitrary input (NaN, negatives, Infinity) to a usable time. */
export function clampPlaybackTime(time: number): number {
  return Number.isFinite(time) && time > 0 ? time : 0
}

/** Read `currentTime` from a media element, tolerating a missing element. */
export function capturePlaybackPosition(video: PlaybackSource | null | undefined): number {
  if (!video) return 0
  return clampPlaybackTime(video.currentTime)
}

/**
 * Seek a media element, clamping to its duration when it is already known.
 * Seeking is best-effort: some browsers throw while the media is not seekable.
 */
export function seekPlaybackVideo(video: PlaybackSource | null | undefined, time: number): number {
  if (!video) return 0
  const target = clampPlaybackTime(time)
  const duration = video.duration
  const bounded =
    typeof duration === "number" && Number.isFinite(duration) && duration > 0
      ? Math.min(target, duration)
      : target
  try {
    video.currentTime = bounded
  } catch {
    // Ignore DOMException from seeking before metadata is loaded.
  }
  return bounded
}

/** Whether an element's metadata has loaded (a finite, positive duration). */
function hasKnownDuration(video: PlaybackSource): boolean {
  const duration = video.duration
  return typeof duration === "number" && Number.isFinite(duration) && duration > 0
}

/**
 * Pause a focus player and detach its source so the browser stops decoding and
 * downloading it. Unmounting alone frees the DOM node, but the media fetch can
 * outlive it, so call this on every teardown path.
 */
export function releasePlaybackVideo(video: PlaybackElement | null | undefined): void {
  if (!video) return
  try {
    video.pause()
  } catch {
    // A detached element may already be inert.
  }
  try {
    video.removeAttribute("src")
  } catch {
    // Ignore.
  }
  try {
    video.load?.()
  } catch {
    // Ignore.
  }
}

/**
 * Owns the shared playback positions and the node -> focus handoff.
 *
 * Lifecycle the controller encodes:
 * - `attachNode`: node player (re)mounts, returns the time to seek to.
 * - `detachNode`: node player unmounts (focus opened or node removed); the live
 *   position is captured and, unless the node is gone, kept for later.
 * - `focusStart`: position the focus player starts at (node live element first).
 * - `attachFocus` / `detachFocus`: focus player mounts / tears down; teardown
 *   hands the final position back and releases the element.
 * - `recordFocusProgress`: keeps the shared position fresh while focus plays.
 */
export class VideoPlaybackController {
  private readonly positions = new Map<string, number>()
  private readonly nodeElements = new Map<string, PlaybackElement>()
  private readonly focusElement: { nodeId: string | null; element: PlaybackElement | null } = {
    nodeId: null,
    element: null,
  }
  /**
   * Pending destructive releases. Releasing an element while it is still in the
   * DOM (pause, drop `src`, reload) would break a React StrictMode remount that
   * re-attaches the same element immediately after detaching it, so release is
   * deferred one microtask and cancelled if the element comes back.
   */
  private readonly releaseTokens = new Map<PlaybackElement, number>()
  private releaseGeneration = 0

  private scheduleRelease(element: PlaybackElement): void {
    const token = ++this.releaseGeneration
    this.releaseTokens.set(element, token)
    queueMicrotask(() => {
      if (this.releaseTokens.get(element) !== token) return
      this.releaseTokens.delete(element)
      releasePlaybackVideo(element)
    })
  }

  private cancelRelease(element: PlaybackElement): void {
    this.releaseTokens.delete(element)
  }

  /** Register a node player and return where it should resume. */
  attachNode(nodeId: NodeId, element: PlaybackElement | null): number {
    if (!nodeId || !element) return 0
    this.cancelRelease(element)

    // A replacement element without a matching detach: keep the old position.
    const previous = this.nodeElements.get(nodeId)
    if (previous && previous !== element) {
      const captured = capturePlaybackPosition(previous)
      if (captured > 0) this.positions.set(nodeId, captured)
      this.nodeElements.delete(nodeId)
    }

    // Resolve before registering so a fresh element's 0s is not the answer.
    const start = this.resolveStart(nodeId)
    this.nodeElements.set(nodeId, element)
    return start
  }

  /**
   * Capture and unregister a node player. Pass `nodeGone` when the node no
   * longer exists so its stale position is dropped instead of resurfacing.
   */
  detachNode(nodeId: NodeId, element?: PlaybackElement | null, nodeGone = false): number {
    if (!nodeId) return 0
    const current = this.nodeElements.get(nodeId)
    if (element && current && current !== element) return 0

    const target = element ?? current
    const position = capturePlaybackPosition(target)
    if (!nodeGone) {
      if (position > 0) {
        // A real position: the focus player starts here.
        this.positions.set(nodeId, position)
      } else if (target && hasKnownDuration(target)) {
        // The node had loaded media and was at the very start (fresh or looped),
        // so honour 0 rather than resuming from an older stored position.
        this.positions.set(nodeId, 0)
      }
      // No position and metadata never loaded: a StrictMode remount of an
      // element that has not sought yet. Keep the stored position intact.
    } else {
      this.positions.delete(nodeId)
    }
    this.nodeElements.delete(nodeId)
    if (target) {
      // Pause immediately; the destructive source detach is deferred so a
      // StrictMode remount of the same element still can play.
      try {
        target.pause()
      } catch {
        // Ignore an already-detached element.
      }
      this.scheduleRelease(target)
    }
    return position
  }

  /** Where the focus player should start for a node. */
  focusStart(nodeId: NodeId): number {
    if (!nodeId) return 0
    return this.resolveStart(nodeId)
  }

  /** The focus player mounted. Returns the position it should start at. */
  attachFocus(nodeId: NodeId, element: PlaybackElement | null): number {
    if (!nodeId || !element) return 0
    this.cancelRelease(element)
    if (this.focusElement.element && this.focusElement.element !== element) {
      // Switching focus to another node: release the previous player first.
      this.detachFocus(this.focusElement.nodeId, this.focusElement.element)
    }
    const start = this.resolveStart(nodeId)
    this.focusElement.nodeId = nodeId
    this.focusElement.element = element
    return start
  }

  /**
   * Capture the focus player's final position and hand it back. The element is
   * paused and its source destroyed, deferred so a StrictMode remount keeps
   * working. Pass `nodeGone` when the node was deleted while focused so the
   * stale position is dropped. Safe to call more than once for one element.
   */
  detachFocus(nodeId: NodeId, element?: PlaybackElement | null, nodeGone = false): number {
    const active = this.focusElement.element
    const target = element ?? active
    if (!target) return 0
    if (active && active !== target) return 0

    const position = capturePlaybackPosition(target)
    if (nodeId && !nodeGone) {
      if (position > 0) {
        // A real position: the node resumes here.
        this.positions.set(nodeId, position)
      } else if (hasKnownDuration(target)) {
        // Metadata was loaded and the user left it at the start; honour the
        // rewind instead of resuming from an older stored position.
        this.positions.set(nodeId, 0)
      }
      // Otherwise the media never loaded; keep whatever came before.
    }
    this.focusElement.nodeId = null
    this.focusElement.element = null
    try {
      target.pause()
    } catch {
      // Ignore a detached element.
    }
    this.scheduleRelease(target)
    if (nodeGone) this.positions.delete(nodeId ?? "")
    return position
  }

  /** Keep the shared position fresh while the focus player runs. */
  recordFocusProgress(nodeId: NodeId, time: number): number {
    if (!nodeId) return 0
    const safe = clampPlaybackTime(time)
    // Ignore the pre-seek 0 tick so a fast enter/exit cannot rewind the node.
    if (safe <= 0) return this.positions.get(nodeId) ?? 0
    this.positions.set(nodeId, safe)
    return safe
  }

  /** Cause any pending deferred release to run now (used on teardown and tests). */
  flushReleases(): void {
    for (const [element, token] of this.releaseTokens) {
      if (this.releaseTokens.get(element) !== token) continue
      this.releaseTokens.delete(element)
      releasePlaybackVideo(element)
    }
  }

  private resolveStart(nodeId: string): number {
    const stored = this.positions.get(nodeId)

    // A focus player still attached for this node holds the freshest position;
    // read it so the node resumes exactly where focus left off.
    if (this.focusElement.nodeId === nodeId && this.focusElement.element) {
      const focusTime = clampPlaybackTime(this.focusElement.element.currentTime)
      if (focusTime > 0 || stored === undefined) return focusTime
    }

    const live = this.nodeElements.get(nodeId)
    if (live) {
      const liveTime = clampPlaybackTime(live.currentTime)
      if (liveTime > 0 || stored === undefined) return liveTime
    }
    return stored ?? 0
  }
}

/** One controller for the whole canvas session. */
export const videoPlayback = new VideoPlaybackController()
