// ─────────────────────────────────────────────────────────────────────────
// Preview window controller
// ─────────────────────────────────────────────────────────────────────────
// The state machine behind PreviewPlayer, without any player SDK or React in
// it. It answers two questions the UI asks forever:
//
//   1. A TimeChanged position arrived — is it still part of this preview,
//      does it seek back to the window start, or does the preview end?
//   2. The user hit Replay — what state is armed while the seek back is
//      still in flight, so late positions from the old pass cannot end the
//      re-armed window or freeze the countdown?
//
// Window semantics (unchanged): play from `startSec`, pause with an end card
// after `durationSec`; seeking back before the start returns to it; replay
// re-arms the window and restores the full remaining time. A second of slack
// around the start covers keyframe-aligned positions.
//
// Out-of-order defence: while a seek is in flight every position is ignored
// until the player's Seeked event lands, and after a replay the first accepted
// position must be at (or just past) the window start — a stale position from
// the previous pass can never re-finish the re-armed preview.
// ─────────────────────────────────────────────────────────────────────────

import { PREVIEW_SLACK_SEC, isBeforePreview, isPastPreview, previewRemaining } from '../../../discover/model.js';

export interface PreviewWindow {
  startSec: number;
  durationSec: number;
}

/** What the component should do in response to a reported position. */
export type PositionDecision =
  | { kind: 'ignore' } // not part of the preview, or a stale position during a seek
  | { kind: 'update'; remainingSec: number } // inside the window: refresh the countdown
  | { kind: 'seekBack' } // before the window: seek back to its start
  | { kind: 'finish' }; // the window has played through: pause and show the end card

export interface PreviewController {
  /** True once the end card is up (until a replay re-arms the window). */
  readonly ended: boolean;
  /** True after an unrecoverable load/playback failure. */
  readonly failed: boolean;
  /** Seconds still shown on the countdown chip. */
  remainingSec: number;
  /**
   * Handles a TimeChanged position. At most one `seekBack` is issued per
   * excursion before the window, and positions that arrive while a seek back
   * (or a replay seek) is in flight are ignored rather than acted on twice.
   */
  onPosition(timeSec: number): PositionDecision;
  /** The player finished a seek: positions are trusted again from here on. */
  onSeeked(): void;
  /** The stream itself reported playback end — same outcome as reaching the cut-off. */
  onPlaybackFinished(): PositionDecision;
  /** Marks the preview failed; sticky for the lifetime of this controller. */
  fail(): boolean;
  /**
   * Re-arms the window for a replay. Positions are ignored until the replay
   * seek lands and playback reports a position at the window start, so the
   * seek's late positions cannot re-finish the preview. Returns the position
   * to seek to.
   */
  rearmForReplay(): number;
}

export function createPreviewController(window: PreviewWindow): PreviewController {
  let reachedWindow = false; // positions before the start offset applies are not seeks
  let seekingBack = false; // a seek is in flight, while old positions still arrive
  let awaitingLanding = false; // after a replay: wait for a position at the window start
  let ended = false;
  let failed = false;
  let remaining = window.durationSec;

  const finish = (): PositionDecision => {
    if (ended || failed) {
      return { kind: 'ignore' };
    }
    ended = true;
    remaining = 0;
    return { kind: 'finish' };
  };

  return {
    get ended() {
      return ended;
    },
    get failed() {
      return failed;
    },
    get remainingSec() {
      return remaining;
    },
    set remainingSec(value: number) {
      remaining = value;
    },

    onPosition(timeSec) {
      if (failed) {
        return { kind: 'ignore' };
      }
      // A seek (a seek-back or a replay) is still running. Every position the
      // clock emits in the meantime belongs to the previous playback position,
      // so none of them can issue a second seek or end the window.
      if (seekingBack) {
        return { kind: 'ignore' };
      }
      if (isBeforePreview(window, timeSec)) {
        if (reachedWindow) {
          seekingBack = true;
          return { kind: 'seekBack' };
        }
        // Before the start offset applies, or the replay has not landed yet.
        return { kind: 'ignore' };
      }
      if (awaitingLanding) {
        // The replay seek has finished (Seeked fired) but stale in-window
        // positions from the old pass may still be queued. Only a position at
        // the window start, give or take the same slack applied elsewhere,
        // can be the real beginning of the replay.
        if (timeSec > window.startSec + PREVIEW_SLACK_SEC + 0.01) {
          return { kind: 'ignore' };
        }
        awaitingLanding = false;
      }
      reachedWindow = true;
      if (ended) {
        return { kind: 'ignore' };
      }
      remaining = previewRemaining(window, timeSec);
      if (isPastPreview(window, timeSec)) {
        return finish();
      }
      return { kind: 'update', remainingSec: remaining };
    },

    onSeeked() {
      // Positions can now be trusted again; the replay landing guard (if any)
      // still applies until the first position at the window start.
      seekingBack = false;
    },

    onPlaybackFinished() {
      return finish();
    },

    fail() {
      if (failed) {
        return false;
      }
      failed = true;
      return true;
    },

    rearmForReplay() {
      ended = false;
      // Ignore positions until the seek lands and the first position at the
      // window start arrives: the replay's seek crosses the whole window
      // backwards, emitting out-of-order positions as it goes.
      reachedWindow = false;
      seekingBack = true;
      awaitingLanding = true;
      remaining = window.durationSec;
      return window.startSec;
    },
  };
}
