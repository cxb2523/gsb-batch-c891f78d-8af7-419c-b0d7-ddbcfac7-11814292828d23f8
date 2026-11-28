// Preview window controller: the cut-off, seeks back before the window and the
// replay re-arming that must ignore late positions from the previous pass.
// Positions and Seeked events are fed in the same order the player emits them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPreviewController } from '../../src/views/components/player/previewController.js';

// Window: plays 30s..90s of the full film.
const WINDOW = { startSec: 30, durationSec: 60 };

describe('previewController normal playback', () => {
  it('counts the remaining time down inside the window', () => {
    const c = createPreviewController(WINDOW);

    assert.deepEqual(c.onPosition(30), { kind: 'update', remainingSec: 60 });
    assert.deepEqual(c.onPosition(75), { kind: 'update', remainingSec: 15 });
    assert.equal(c.remainingSec, 15);
    assert.equal(c.ended, false);
  });

  it('finishes exactly at the end of the window, and only once', () => {
    const c = createPreviewController(WINDOW);

    assert.equal(c.onPosition(89.9).kind, 'update');
    assert.deepEqual(c.onPosition(90), { kind: 'finish' });
    assert.equal(c.ended, true);
    assert.equal(c.remainingSec, 0);

    // Positions keep arriving after the end card; the preview must not re-fire.
    assert.deepEqual(c.onPosition(95), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(400), { kind: 'ignore' });
  });

  it('PlaybackFinished ends the preview the same way as reaching the cut-off', () => {
    const c = createPreviewController(WINDOW);
    assert.deepEqual(c.onPlaybackFinished(), { kind: 'finish' });
    assert.deepEqual(c.onPlaybackFinished(), { kind: 'ignore' });
  });

  it('ignores positions reported before playback ever reaches the window', () => {
    const c = createPreviewController(WINDOW);
    // The startOffset seek means early TimeChanged events can sit at 0..29.
    assert.deepEqual(c.onPosition(0), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(12), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(28.9), { kind: 'ignore' }); // inside the 1s slack

    c.onSeeked();
    assert.deepEqual(c.onPosition(30), { kind: 'update', remainingSec: 60 });
  });
});

describe('previewController seeking back before the window', () => {
  it('issues a single seek back and ignores stale positions until Seeked lands', () => {
    const c = createPreviewController(WINDOW);
    c.onPosition(45); // inside the window first

    assert.deepEqual(c.onPosition(10), { kind: 'seekBack' }, 'the user dragged before the window');
    // Old positions are still in flight while the seek executes.
    assert.deepEqual(c.onPosition(8), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(40), { kind: 'ignore' }, 'even an in-window position is stale mid-seek');
    assert.deepEqual(c.onPosition(0), { kind: 'ignore' }, 'no second seek is issued for the same excursion');

    c.onSeeked(); // the player reports the seek completed
    const back = c.onPosition(31);
    assert.equal(back.kind, 'update');
    assert.equal(c.ended, false);
  });

  it('resumes normal updates from the window start once Seeked lands', () => {
    const c = createPreviewController(WINDOW);
    c.onPosition(45);
    assert.deepEqual(c.onPosition(5), { kind: 'seekBack' });

    // Positions stay suppressed until the player reports the seek completed.
    assert.deepEqual(c.onPosition(32), { kind: 'ignore' });
    c.onSeeked();
    const back = c.onPosition(32);
    assert.equal(back.kind, 'update', 'after Seeked, in-window positions update the countdown again');
    assert.equal(c.remainingSec, 58);
  });

  it('a seek past the cut-off still ends the preview', () => {
    const c = createPreviewController(WINDOW);
    c.onPosition(40);
    assert.deepEqual(c.onPosition(120), { kind: 'finish' });
  });
});

describe('previewController replay', () => {
  it('re-arms the window and restores the full remaining time', () => {
    const c = createPreviewController(WINDOW);
    c.onPosition(90); // end card is up
    assert.equal(c.ended, true);

    const seekTo = c.rearmForReplay();
    assert.equal(seekTo, 30);
    assert.equal(c.ended, false);
    assert.equal(c.remainingSec, 60, 'the countdown is reset, not left at zero');
  });

  it('ignores every late position the replay seek emits, then restarts at the window', () => {
    const c = createPreviewController(WINDOW);
    c.onPosition(90);
    c.rearmForReplay();

    // The seek back crosses the whole window: these arrive out of order.
    assert.deepEqual(c.onPosition(89), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(40), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(0), { kind: 'ignore' });

    c.onSeeked();
    // A stale in-window position can still be queued behind the Seeked event.
    assert.deepEqual(c.onPosition(89), { kind: 'ignore' }, 'the stale pass cannot re-end the replay');
    assert.deepEqual(c.onPosition(60), { kind: 'ignore' });
    assert.equal(c.ended, false);
    assert.equal(c.remainingSec, 60, 'the countdown does not get eaten by stale positions');

    // The first position at the window start is the real beginning of the replay.
    assert.deepEqual(c.onPosition(30), { kind: 'update', remainingSec: 60 });
    assert.deepEqual(c.onPosition(60), { kind: 'update', remainingSec: 30 });
    assert.deepEqual(c.onPosition(90), { kind: 'finish' }, 'the re-armed window ends on its own cut-off');
  });

  it('accepts a keyframe-aligned landing just past the start, within the slack', () => {
    const c = createPreviewController(WINDOW);
    c.rearmForReplay();
    c.onSeeked();
    assert.deepEqual(c.onPosition(31), { kind: 'update', remainingSec: 59 });
  });

  it('rejects a landing position further into the window than the slack', () => {
    const c = createPreviewController(WINDOW);
    c.rearmForReplay();
    c.onSeeked();
    assert.deepEqual(c.onPosition(32), { kind: 'ignore' }, '32s is a stale position, not the replay start');
  });

  it('still seeks back before the window again after the replay has started', () => {
    const c = createPreviewController(WINDOW);
    c.rearmForReplay();
    c.onSeeked();
    c.onPosition(30);
    c.onPosition(45); // replay is playing inside the window

    assert.deepEqual(c.onPosition(5), { kind: 'seekBack' });
  });
});

describe('previewController failure', () => {
  it('is sticky: once failed, every position and finish is ignored', () => {
    const c = createPreviewController(WINDOW);
    assert.equal(c.fail(), true);
    assert.equal(c.fail(), false, 'a second failure is a no-op');
    assert.equal(c.failed, true);

    assert.deepEqual(c.onPosition(45), { kind: 'ignore' });
    assert.deepEqual(c.onPosition(90), { kind: 'ignore' });
    assert.deepEqual(c.onPlaybackFinished(), { kind: 'ignore' });
    assert.equal(c.ended, false);
  });
});
