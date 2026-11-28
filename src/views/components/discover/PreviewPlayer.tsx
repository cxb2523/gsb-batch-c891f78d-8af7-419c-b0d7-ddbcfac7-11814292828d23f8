import { Player, type PlayerAPI, PlayerEvent, type SourceConfig } from 'bitmovin-player';
import { UIFactory } from 'bitmovin-player-ui';
import 'bitmovin-player-ui/dist/css/bitmovinplayer-ui.css';
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';
import { type Film, type Preview } from '../../../discover/model.js';
import '../../utils/routeWindowOpenToHost.js';
import { ICON } from '../cover.js';
import { Icon } from '../Icon.js';
import { createManagedSession } from '../player/managedPlayerSession.js';
import { createPreviewController, type PreviewController } from '../player/previewController.js';
import { PlayerLoading, PreviewErrorCard } from './shared.js';

const LOAD_TIMEOUT_MS = 30_000; // how long a source may take to load before the stage reports a failure

export interface PreviewPlayerProps {
  film: Film & { preview: Preview };
  licenseKey: string;
  /** Fires each time the preview window plays through (again after a replay). */
  onEnded?: () => void;
  /** Fires once if the preview cannot load or play here. */
  onError?: () => void;
  /** Fires when the user replays the preview from the end card. */
  onReplay?: () => void;
  /** The hand-off to the full film, shown on the end card and on the error card. */
  handoff?: ReactNode;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/**
 * Plays a preview window of a film: from `preview.startSec` for
 * `preview.durationSec`, then pauses and shows an end card. The window is
 * enforced client-side on the full film's stream, so a "trailer" needs no
 * separate encode. Any catalogue can offer previews this way. The player's
 * seek bar still spans the whole film: seeking past the window ends the
 * preview, and seeking back before it returns to the window's start.
 *
 * Mounts the Bitmovin Player into a ref'd node that React leaves alone, since
 * the player appends its own DOM. Overlays are siblings React controls. Mount
 * one instance per film (`key={film.id}`); the player is not reused across films.
 *
 * A managed session owns the load, its deadline and every event binding, and
 * a preview controller owns the window state machine, so late loads and
 * out-of-order events can never touch a torn-down or re-armed preview.
 */
export function PreviewPlayer({ film, licenseKey, onEnded, onError, onReplay, handoff }: PreviewPlayerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<PlayerAPI | null>(null);
  const controllerRef = useRef<PreviewController | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [remaining, setRemaining] = useState(film.preview.durationSec);

  const { stream, startSec, durationSec } = film.preview;

  // Called from player events, which are wired once per film: these always see
  // the parent's latest callbacks without rebuilding the player.
  const fireEnded = useEffectEvent(() => onEnded?.());
  const fireError = useEffectEvent(() => onError?.());

  useEffect(() => {
    const node = mountRef.current;
    if (!node) {
      return;
    }

    // One container per player, so teardown can detach this player's DOM alone.
    const container = document.createElement('div');
    node.appendChild(container);

    const player: PlayerAPI = new Player(container, {
      key: licenseKey,
      // Playback starts manually after load() so the play() promise is ours to
      // catch; config autoplay leaves an uncaught rejection when blocked.
      playback: { autoplay: false, muted: true },
      // A preview plays in a small widget: never fetch renditions larger than
      // the player, which would otherwise climb to 4K on a fast connection.
      adaptation: { limitToPlayerSize: true },
      ui: false,
    });
    playerRef.current = player;
    const uiManager = UIFactory.buildUI(player);

    const session = createManagedSession(player, { timeoutMs: LOAD_TIMEOUT_MS });
    const controller = createPreviewController({ startSec, durationSec });
    controllerRef.current = controller;

    const fail = (detail: string) => {
      // The controller makes failure sticky; the session's unload stops any
      // load still in flight so a late Ready cannot clear the error card.
      if (!controller.fail()) {
        return;
      }
      setError(detail);
      fireError();
    };

    const finish = () => {
      if (controller.ended || controller.failed) {
        return;
      }
      player.pause();
      setEnded(true);
      setRemaining(0);
      fireEnded();
    };

    session.bind(PlayerEvent.Ready, () => {
      setLoading(false);
    });
    session.bind(PlayerEvent.TimeChanged, e => {
      const decision = controller.onPosition((e as { time: number }).time);
      switch (decision.kind) {
        case 'seekBack':
          player.seek(startSec); // the user sought back before the window
          break;
        case 'update':
          setRemaining(decision.remainingSec);
          break;
        case 'finish':
          finish();
          break;
        case 'ignore':
          break;
      }
    });
    // A seek has actually completed: positions reported afterwards are real,
    // so the controller can stop suppressing them.
    session.bind(PlayerEvent.Seeked, () => controller.onSeeked());
    session.bind(PlayerEvent.PlaybackFinished, () => {
      if (controller.onPlaybackFinished().kind === 'finish') {
        finish();
      }
    });
    session.bind(PlayerEvent.Error, e => {
      const err = e as { code?: unknown; message?: string };
      fail(`Error ${String(err.code)}: ${err.message ?? 'playback failed'}`);
    });

    const source: SourceConfig = { title: film.title, options: { startOffset: startSec } };
    if (stream.type === 'hls') {
      source.hls = stream.url;
    } else {
      source.dash = stream.url;
    }

    void session.load(source).then(result => {
      if (result.status === 'superseded' || session.disposed) {
        return; // unmounted or switched source: this preview no longer exists
      }
      if (result.status === 'error') {
        fail(result.error.message);
        return;
      }
      // In a sandbox that blocks even muted autoplay the rejection is benign;
      // the user can press play.
      player.play().catch(() => {});
    });

    return () => {
      // One teardown: clear the load deadline, unbind every event and unload
      // an in-flight source, then take the player apart.
      session.dispose();
      playerRef.current = null;
      controllerRef.current = null;
      uiManager.release();
      container.remove();
      void player.destroy().catch(() => {});
    };
    // useEffectEvent callbacks are stable by design and always call the latest
    // props, so they are intentionally omitted; the rest key the player per film.
  }, [film.title, stream.url, stream.type, startSec, durationSec, licenseKey]);

  const replay = () => {
    const player = playerRef.current;
    const controller = controllerRef.current;
    if (!player || !controller) {
      return;
    }
    // Re-arm the window and reset the countdown before the seek: positions the
    // seek back still emits are ignored until playback is inside the window
    // again, so they cannot re-finish the replay or leave "0:00 left" up.
    const seekTo = controller.rearmForReplay();
    setEnded(false);
    setRemaining(durationSec);
    onReplay?.();
    player.seek(seekTo);
    player.play().catch(() => {});
  };

  return (
    <div className="player-stage preview-stage">
      <div className="player-mount" ref={mountRef} />
      {!loading && !error && !ended ? (
        <div className="preview-chip" aria-live="off">
          Preview · {clock(remaining)} left
        </div>
      ) : null}
      {loading && !error ? <PlayerLoading title={film.title} /> : null}
      {error ? (
        <PreviewErrorCard title={film.title} handoff={handoff} detail={error} />
      ) : ended ? (
        <div className="preview-end">
          <div className="preview-end-kicker">That was the preview</div>
          <div className="preview-end-title">{film.title}</div>
          <div className="preview-end-actions">
            {handoff}
            <button className="btn btn-ghost" onClick={replay}>
              <Icon html={ICON.replay} />
              Replay preview
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
