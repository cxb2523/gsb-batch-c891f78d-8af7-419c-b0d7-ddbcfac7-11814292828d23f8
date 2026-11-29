import React, { useEffect, useRef, useState } from "react";
import { AudioVisualizer } from "react-audio-visualize";

import AudioControls from "./AudioControls";
import TrackBar from "./TrackBar";

import volumeSVG from "../icons/volume.svg";
import muteSVG from "../icons/mute.svg";
import repeatSVG from "../icons/repeat.svg";
import repeatOneSVG from "../icons/repeat-one.svg";
import Timer from "./Timer";

interface AudioElementNativeProps {
  /**
   * The address or URL of the a audio resource that is to be considered.
   */
  src: string;
  /**
   * Sets a flag to specify whether playback should restart after it completes. Defaults to `false`
   */
  loop?: boolean;
  /**
   * Initial volume level for the audio, minimum being `0`, maximum being `1`. Defaults to `0.75`
   */
  volume?: number;
  /**
   * Sets a flag that indicates whether the audio is muted. Defaults to `false`
   */
  muted?: boolean;
  /**
   * Sets a value that indicates whether to start playing the media automatically. Defaults to `false`
   */
  autoplay?: boolean;
  /**
   * The CORS setting for this media element. {@link https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/crossOrigin MDN Reference}. Defaults to `null`
   */
  crossOrigin?: string;
  /**
   * Sets a value indicating what data should be preloaded, if any. Defaults to empty string
   */
  preload?: "" | "none" | "metadata" | "auto";
  /**
   * Sets the rate at which media is being played back. Defaults to `1.0`
   */
  playbackRate?: number;
}

interface AudioElementEventProps {
  onabort?: ((this: GlobalEventHandlers, ev: UIEvent) => any) | null;
  oncanplay?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  oncanplaythrough?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  ondurationchange?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onemptied?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onended?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onerror?: OnErrorEventHandler | null;
  onloadeddata?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onloadedmetadata?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onloadstart?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onpause?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onplay?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onplaying?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onprogress?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onratechange?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onseeked?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onseeking?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onstalled?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onsuspend?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  ontimeupdate?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onvolumechange?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
  onwaiting?: ((this: GlobalEventHandlers, ev: Event) => any) | null;
}

interface AudioPlayerProps {
  /**
   * Displays a minimal version of the audio player, with only the play/pause button, track bar and timestamp. Defaults to `false`
   */
  minimal?: boolean;
  /**
   * Width of the audio player
   */
  width: number;
  /**
   * Width of each individual bar in the visualization. Defaults to `2`
   */
  barWidth?: number;
  /**
   * Gap between each individual bar in the visualization. Defaults to `1`
   */
  gap?: number;
  /**
   * Represents whether the audio visualization (waveform) should be displayed. Defaults to `true`
   */
  visualise?: boolean;
  /**
   * Height of the visualization / trackbar area. Defaults to `75`
   */
  trackHeight?: number;
  /**
   * Background color for the audio player. Defaults to `#EFEFEF`
   */
  backgroundColor?: string;
  /**
   * Bar color for the bars in the visualization. This only applies to bars that have not currently been played
   */
  barColor?: string;
  /**
   * Bar color for the bars that have been played
   */
  barPlayedColor?: string;
  /**
   * Represents whether the skip forward/backward options should be displayed. Defaults to `true`. Not applicable when `minimal` is set to `true`
   */
  allowSkip?: boolean;
  /**
   * The number of seconds to skip forward/backward. Defaults to `5`
   */
  skipDuration?: number;
  /**
   * Represents whether to show the loop options. Defaults to `true`
   */
  showLoopOption?: boolean;
  /**
   * Represents whether the volume control should be shown. Defaults to `true`
   */
  showVolumeControl?: boolean;
  /**
   * Color for the audio seek bar
   */
  seekBarColor?: string;
  /**
   * Color for the volumn control
   */
  volumeControlColor?: string;
  /**
   * Hides the seek bar if set to `true`, the audio will still be seekable. Defaults to `false`
   */
  hideSeekBar?: boolean;
  /**
   * Hides the seek knob when audio is playing if set to `true`. Defaults to `false`
   */
  hideSeekKnobWhenPlaying?: boolean;
}

const AudioPlayer: React.FC<
  AudioElementNativeProps & AudioElementEventProps & AudioPlayerProps
> = ({
  // native props
  src,
  loop = false,
  volume = 0.75,
  muted = false,
  autoplay = false,
  crossOrigin = null,
  preload = "",
  playbackRate = 1.0,
  // audio element events
  onabort = null,
  oncanplay = null,
  oncanplaythrough = null,
  ondurationchange = null,
  onemptied = null,
  onended = null,
  onerror = null,
  onloadeddata = null,
  onloadedmetadata = null,
  onloadstart = null,
  onpause = null,
  onplay = null,
  onplaying = null,
  onprogress = null,
  onratechange = null,
  onseeked = null,
  onseeking = null,
  onstalled = null,
  onsuspend = null,
  ontimeupdate = null,
  onvolumechange = null,
  onwaiting = null,
  // Audio player props
  minimal = false,
  width,
  trackHeight = 75,
  barWidth = 2,
  gap = 1,
  visualise = true,
  backgroundColor = "#EFEFEF",
  barColor,
  barPlayedColor,
  allowSkip = true,
  skipDuration = 5,
  showLoopOption = true,
  showVolumeControl = true,
  seekBarColor,
  volumeControlColor,
  hideSeekBar = false,
  hideSeekKnobWhenPlaying = false,
}) => {
  const [blob, setBlob] = useState<Blob | undefined>(undefined);
  // One audio element for the whole component lifetime; every src change is
  // handled through refs/effects instead of recreating the element.
  const elementRef = useRef<HTMLAudioElement | null>(null);
  if (elementRef.current === null) {
    elementRef.current = new Audio();
  }
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [internalVolume, setVolume] = useState<number>(volume);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isLoop, setIsLoop] = useState<boolean>(loop);

  // Refs holding the values needed inside long-lived listeners and the
  // requestAnimationFrame loop, so they always read the latest state.
  const loopRef = useRef<boolean>(loop);
  const durationRef = useRef<number>(0);
  const objectUrlRef = useRef<string | null>(null);
  // Monotonic token identifying the latest src request. Stale requests use an
  // older token and are never allowed to touch state or the audio element.
  const requestIdRef = useRef<number>(0);
  // Handle of the single active time-update loop.
  const rafRef = useRef<number | null>(null);

  const stopTick = (): void => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const startTick = (): void => {
    // Guarantee a single active loop: any previously scheduled frame is
    // cancelled before a new one is requested.
    stopTick();
    const tick = (): void => {
      if (rafRef.current === null) return;
      setCurrentTime(elementRef.current?.currentTime ?? 0);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  // Converge play/pause state with the actual media element. Driving the
  // component from native events keeps rAF, the button and `isPlaying` in sync
  // regardless of who triggered playback (button, autoplay, loop restart).
  useEffect(() => {
    const element = elementRef.current as HTMLAudioElement;

    const handlePlay = (): void => {
      setIsPlaying(true);
      startTick();
    };
    const handlePause = (): void => {
      stopTick();
      setIsPlaying(false);
    };

    element.addEventListener("play", handlePlay);
    element.addEventListener("pause", handlePause);

    return () => {
      element.removeEventListener("play", handlePlay);
      element.removeEventListener("pause", handlePause);
      stopTick();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Playback ending: loop restarts from the beginning, otherwise the audio
  // stops at the end and returns to a state where it can be played again.
  useEffect(() => {
    const element = elementRef.current as HTMLAudioElement;

    const handleEnded = (): void => {
      if (loopRef.current) {
        element.currentTime = 0;
        setCurrentTime(0);
        const playPromise = element.play();
        playPromise?.then?.(() => undefined).catch?.(() => undefined);
        return;
      }
      stopTick();
      element.pause();
      element.currentTime = 0;
      setCurrentTime(0);
      setIsPlaying(false);
    };

    element.addEventListener("ended", handleEnded);
    return () => {
      element.removeEventListener("ended", handleEnded);
    };
  }, []);

  // Fetch, decode and wire the audio whenever `src` changes. The cleanup
  // stops playback, revokes the previous object URL and closes the
  // AudioContext; the request token ensures late responses of an old src can
  // never overwrite the new src's state.
  useEffect(() => {
    const element = elementRef.current as HTMLAudioElement;
    const requestId = ++requestIdRef.current;

    // Tear down whatever the previous src had started.
    const previousObjectUrl = objectUrlRef.current;
    if (previousObjectUrl) {
      element.pause();
      URL.revokeObjectURL(previousObjectUrl);
      objectUrlRef.current = null;
    }
    stopTick();
    setIsPlaying(false);
    setCurrentTime(0);
    durationRef.current = 0;
    setDuration(0);
    setBlob(undefined);
    element.removeAttribute("src");
    element.currentTime = 0;

    let cancelled = false;
    let nextObjectUrl: string | null = null;
    let audioContext: AudioContext | null = null;

    const isCurrentRequest = (): boolean =>
      !cancelled && requestIdRef.current === requestId;

    const applyAvailableDuration = (value: number): void => {
      if (Number.isFinite(value) && value > 0) {
        durationRef.current = value;
        setDuration(value);
      }
    };

    const handleDurationChange = (): void => {
      if (!isCurrentRequest()) return;
      // Use the element's duration whenever it becomes available; the decoded
      // duration is applied first when decoding succeeds.
      applyAvailableDuration(element.duration);
    };
    element.addEventListener("durationchange", handleDurationChange);

    fetch(src)
      .then(async (response): Promise<void> => {
        if (!isCurrentRequest()) return;
        const fetchedBlob = await response.blob();
        if (!isCurrentRequest()) return;

        const arrayBuffer = await fetchedBlob.arrayBuffer();
        if (!isCurrentRequest()) return;

        nextObjectUrl = URL.createObjectURL(fetchedBlob);
        if (!isCurrentRequest()) {
          URL.revokeObjectURL(nextObjectUrl);
          return;
        }

        objectUrlRef.current = nextObjectUrl;
        element.src = nextObjectUrl;
        element.volume = volume;
        element.loop = loopRef.current;
        element.muted = muted;
        element.autoplay = autoplay;
        element.crossOrigin = crossOrigin;
        element.preload = preload;
        element.playbackRate = playbackRate;

        setBlob(fetchedBlob);
        setCurrentTime(0);

        const AudioContextConstructor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (AudioContextConstructor) {
          audioContext = new AudioContextConstructor();
          try {
            const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
            if (isCurrentRequest() && audioBuffer) {
              applyAvailableDuration(audioBuffer.duration);
            }
          } catch {
            // Decoding failed: rely on the element's durationchange event.
          }
        }
      })
      .catch(() => {
        // Network/decode failures leave the player in its reset state rather
        // than surfacing an unhandled rejection.
      });

    return () => {
      cancelled = true;
      element.removeEventListener("durationchange", handleDurationChange);
      stopTick();
      element.pause();
      if (audioContext) {
        audioContext.close().catch(() => undefined);
        audioContext = null;
      }
      // Only revoke the URL this run created; a newer run may already own
      // objectUrlRef and its URL must survive.
      if (nextObjectUrl && objectUrlRef.current === nextObjectUrl) {
        URL.revokeObjectURL(nextObjectUrl);
        objectUrlRef.current = null;
      }
      setIsPlaying(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  // Keep native element event handlers pointed at the latest props. Assigning
  // on every render mirrors the original behaviour without leaking listeners.
  useEffect(() => {
    const element = elementRef.current as HTMLAudioElement;
    element.onabort = onabort;
    element.oncanplay = oncanplay;
    element.oncanplaythrough = oncanplaythrough;
    element.ondurationchange = ondurationchange;
    element.onemptied = onemptied;
    element.onended = onended;
    element.onerror = onerror;
    element.onloadeddata = onloadeddata;
    element.onloadedmetadata = onloadedmetadata;
    element.onloadstart = onloadstart;
    element.onpause = onpause;
    element.onplay = onplay;
    element.onplaying = onplaying;
    element.onprogress = onprogress;
    element.onratechange = onratechange;
    element.onseeked = onseeked;
    element.onseeking = onseeking;
    element.onstalled = onstalled;
    element.onsuspend = onsuspend;
    element.ontimeupdate = ontimeupdate;
    element.onvolumechange = onvolumechange;
    element.onwaiting = onwaiting;
  });

  // Sync native props that can change after the src has been loaded.
  useEffect(() => {
    setIsLoop(loop);
    loopRef.current = loop;
    (elementRef.current as HTMLAudioElement).loop = loop;
  }, [loop]);

  useEffect(() => {
    setVolume(volume);
    (elementRef.current as HTMLAudioElement).volume = volume;
  }, [volume]);

  useEffect(() => {
    setIsMuted(muted);
    (elementRef.current as HTMLAudioElement).muted = muted;
  }, [muted]);

  useEffect(() => {
    (elementRef.current as HTMLAudioElement).playbackRate = playbackRate;
  }, [playbackRate]);

  const playAudio = (): void => {
    const element = elementRef.current as HTMLAudioElement;
    if (!element.src) return;
    const playPromise = element.play();
    // Real browsers return a promise; jsdom returns undefined.
    playPromise?.then?.(() => undefined).catch?.(() => undefined);
  };

  const pauseAudio = (): void => {
    elementRef.current?.pause();
  };

  const muteAudio = (): void => {
    const element = elementRef.current as HTMLAudioElement;
    element.volume = 0;
    setIsMuted(true);
  };

  const unMuteAudio = (): void => {
    const element = elementRef.current as HTMLAudioElement;
    element.volume = volume;
    setIsMuted(false);
  };

  const setAudioVolume = (vol: number): void => {
    setIsMuted(false);
    setVolume(vol);
    (elementRef.current as HTMLAudioElement).volume = vol;
  };

  const setAudioTime = (time: number): void => {
    const element = elementRef.current as HTMLAudioElement;
    element.currentTime = time;
    setCurrentTime(time);
  };

  const toggleAudioLoop = (): void => {
    const next = !isLoop;
    setIsLoop(next);
    loopRef.current = next;
    (elementRef.current as HTMLAudioElement).loop = next;
  };

  const skipForwards = (): void => {
    setAudioTime(Math.min(durationRef.current, currentTime + skipDuration));
  };
  const skipBackwards = (): void => {
    setAudioTime(Math.max(0, currentTime - skipDuration));
  };

  const seekTo = (time: number): void => {
    setAudioTime(time);
  };

  // const seekStart = () => {
  //   audio?.pause()
  // }

  return (
    <div
      style={{
        backgroundColor,
        borderRadius: "5px",
        width,
        height: "max-content",
        display: "flex",
        gap: 10,
        flexDirection: "column",
        alignItems: "center",
        padding: minimal ? "7px 10px" : "10px 20px 15px",
        position: "relative",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-evenly",
          gap: minimal ? 10 : 15,
          width,
        }}
      >
        {minimal ? (
          <AudioControls
            isPlaying={isPlaying}
            allowSkip={false}
            onPauseClick={pauseAudio}
            onPlayClick={playAudio}
            onSkipBackwardClick={skipBackwards}
            onSkipForwardClick={skipForwards}
          />
        ) : (
          <Timer seconds={currentTime} />
        )}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr",
            gridTemplateRows: "1fr",
            width: width * 0.7,
            height: trackHeight,
          }}
        >
          {visualise && blob && (
            <AudioVisualizer
              width={width * 0.7}
              height={trackHeight}
              barWidth={barWidth}
              gap={gap}
              blob={blob}
              currentTime={currentTime}
              backgroundColor={backgroundColor}
              barColor={barColor}
              barPlayedColor={barPlayedColor}
              style={{
                gridColumn: 1 / 1,
                gridRow: 1 / 1,
                placeSelf: "center",
              }}
            />
          )}
          <TrackBar
            total={duration}
            current={currentTime}
            setCurrent={seekTo}
            color={seekBarColor}
            showTrack={!hideSeekBar}
            showKnob={!(hideSeekKnobWhenPlaying && isPlaying)}
            data-testid="seek-trackbar"
          />
        </div>
        <Timer
          seconds={minimal && isPlaying ? currentTime : Math.round(duration)}
        />
      </div>
      {/* Controls */}

      {!minimal && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            placeItems: "center",

            width: "98%",
          }}
        >
          {showLoopOption && (
            <img
              src={isLoop ? repeatSVG : repeatOneSVG}
              onClick={toggleAudioLoop}
              title={"Loop"}
              style={{
                cursor: "pointer",
                justifySelf: "flex-start",
                height: 16,
                width: 16,
              }}
            />
          )}
          <AudioControls
            isPlaying={isPlaying}
            allowSkip={allowSkip}
            onPauseClick={pauseAudio}
            onPlayClick={playAudio}
            onSkipBackwardClick={skipBackwards}
            onSkipForwardClick={skipForwards}
          />
          {showVolumeControl && (
            <div
              style={{
                display: "flex",
                gap: 8,
                justifySelf: "flex-end",
                width: 80,
              }}
            >
              <img
                src={!isMuted && internalVolume > 0 ? volumeSVG : muteSVG}
                onClick={isMuted ? unMuteAudio : muteAudio}
                title={isMuted ? "Un-mute" : "Mute"}
                style={{
                  cursor: "pointer",
                  height: 16,
                  width: 16,
                }}
              />
              <TrackBar
                current={internalVolume}
                total={1}
                setCurrent={setAudioVolume}
                color={volumeControlColor}
                data-testid="volume"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export { AudioPlayer };
