import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import html from './fixtures/review-page.html?raw';
import { createDefaultPreferences } from '../src/entities/preferences.entity';
import type { ClipData } from '../src/entities/clip.entity';
import type { MessageCatalog } from '../src/shared/services/i18n.service';
import type { VideoJsPlayer } from '../src/features/video-player/video-js.port';
import { ValvePlayerHost } from '../src/features/valve-interop/adapters/valve-player-host.adapter';
import { PlyrAdapter } from '../src/features/video-player/adapters/plyr.adapter';
import { VideoJsAdapter } from '../src/features/video-player/adapters/video-js.adapter';

vi.mock('../src/shared/services/i18n.service', async (importOriginal) => ({
  ...await importOriginal<object>(), getMessage: (key: string) => key,
}));

const clip = (taskId: string, start: number): ClipData => ({
  taskId,
  sourceWebmUrl: `https://replay-video.valve.net/${taskId}.webm`,
  videoId: taskId,
  reviewType: 'legacy',
  eventTime: 5,
  range: { start, end: start + 68 },
  app: 'cs2',
  clipCount: null,
  matchTimestamp: null,
  webmDuration: 90,
});

const catalog = { videoJsLocale: 'en', triggerMarkerLabel: 'Event' } as MessageCatalog;

let play: ReturnType<typeof vi.spyOn>;
let plyrAdapter: PlyrAdapter | null;
let videoJsAdapter: VideoJsAdapter | null;

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.innerHTML = html;
  sessionStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true });
    this.dispatchEvent(new Event('pause'));
  });
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false });
    this.dispatchEvent(new Event('play'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const video = document.querySelector<HTMLVideoElement>('#video_html5_api')!;
  video.className = 'vjs-tech';
  Object.defineProperty(video, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA });
});

afterEach(async () => {
  plyrAdapter?.dispose(); plyrAdapter = null;
  videoJsAdapter?.dispose(); videoJsAdapter = null;
  delete window.videojs;
  await vi.runAllTimersAsync();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('PlyrAdapter load lifecycle', () => {
  const createAdapter = (): PlyrAdapter => {
    plyrAdapter = new PlyrAdapter({
      playerHost: new ValvePlayerHost(() => {}),
      catalog: () => catalog,
      onPreferences: vi.fn(),
      onPlayerOverlay: vi.fn(),
    });
    return plyrAdapter;
  };

  beforeEach(() => {
    vi.stubGlobal('TextTrack', class TextTrack {});
    // Mount through the shim path so the adapter owns a fresh review video.
    document.querySelector('#verdictbuttons_cheating')!.remove();
    document.querySelector('[name=verdict_tick]')!.remove();
  });

  it('aborts the first of two consecutive loads without letting it move the second load', async () => {
    const adapter = createAdapter();
    adapter.configure(createDefaultPreferences(), clip('first', 2));
    const video = document.querySelector<HTMLVideoElement>('#vacnet-review-video')!;
    Object.defineProperty(video, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA });
    const host = document.querySelector('.vacnet-review-player-host')!;

    const first = adapter.load('https://replay-video.valve.net/first.webm', clip('first', 2), new AbortController().signal);
    expect(host.classList.contains('vacnet-video-loading')).toBe(true);

    const second = adapter.load('https://replay-video.valve.net/second.webm', clip('second', 9), new AbortController().signal);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });

    // The superseded load must not strip the current generation's mask or seek.
    expect(host.classList.contains('vacnet-video-loading')).toBe(true);
    expect(video.currentTime).toBe(0);

    video.dispatchEvent(new Event('loadedmetadata'));
    await second;
    expect(video.src).toBe('https://replay-video.valve.net/second.webm');
    expect(video.currentTime).toBe(9);
    expect(video.paused).toBe(false);
    expect(host.classList.contains('vacnet-video-loading')).toBe(false);
  });

  it('aborts a load waiting for seek data when the next load starts', async () => {
    const adapter = createAdapter();
    adapter.configure(createDefaultPreferences(), clip('first', 2));
    const video = document.querySelector<HTMLVideoElement>('#vacnet-review-video')!;
    // Only metadata is available, so the first load parks in the seek-data wait.
    Object.defineProperty(video, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_METADATA });
    const host = document.querySelector('.vacnet-review-player-host')!;

    const first = adapter.load('https://replay-video.valve.net/first.webm', clip('first', 2), new AbortController().signal);
    video.dispatchEvent(new Event('loadedmetadata'));
    await vi.advanceTimersByTimeAsync(0);
    expect(video.currentTime).toBe(2);

    const second = adapter.load('https://replay-video.valve.net/second.webm', clip('second', 9), new AbortController().signal);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(play).not.toHaveBeenCalled();
    expect(host.classList.contains('vacnet-video-loading')).toBe(true);

    Object.defineProperty(video, 'readyState', { configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA });
    video.dispatchEvent(new Event('loadedmetadata'));
    await second;
    expect(video.currentTime).toBe(9);
    expect(video.paused).toBe(false);
    expect(host.classList.contains('vacnet-video-loading')).toBe(false);
  });

  it('aborts an in-flight load on dispose without touching the player again', async () => {
    const adapter = createAdapter();
    adapter.configure(createDefaultPreferences(), clip('first', 2));
    const video = document.querySelector<HTMLVideoElement>('#vacnet-review-video')!;

    const loading = adapter.load('https://replay-video.valve.net/first.webm', clip('first', 2), new AbortController().signal);
    adapter.dispose();
    plyrAdapter = null;

    await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    expect(play).not.toHaveBeenCalled();
    expect(video.currentTime).toBe(0);
  });
});

describe('VideoJsAdapter load lifecycle', () => {
  const createVideoJsPlayer = (video: HTMLVideoElement) => {
    const listeners = new Map<string, Set<() => void>>();
    let rate = 1;
    let paused = true;
    const playMock = vi.fn(() => { paused = false; return Promise.resolve(); });
    const pauseMock = vi.fn(() => { paused = true; });
    const currentTimeSet = vi.fn((value: number) => { video.currentTime = value; });
    const player = {
      id: () => 'video',
      el: () => video.parentElement as HTMLElement,
      currentTime: (value?: number): number | void => {
        if (value === undefined) return video.currentTime;
        currentTimeSet(value);
      },
      duration: () => 90,
      pause: pauseMock,
      play: playMock,
      paused: () => paused,
      playbackRate: (value?: number): number | void => {
        if (value === undefined) return rate;
        rate = value;
      },
      preload: vi.fn(),
      src: vi.fn(),
      volume: (value?: number): number | void => { if (value === undefined) return 1; },
      muted: (value?: boolean): boolean | void => { if (value === undefined) return false; },
      language: (value?: string): string | void => { if (value === undefined) return 'en'; },
      on: (type: string, listener: () => void) => {
        const set = listeners.get(type) ?? new Set<() => void>();
        set.add(listener);
        listeners.set(type, set);
      },
      off: (type: string, listener: () => void) => { listeners.get(type)?.delete(listener); },
    } as unknown as VideoJsPlayer;
    window.videojs = Object.assign(() => player, {
      VERSION: '8.23.3',
      getPlayer: () => player,
      getPlayers: () => ({ video: player }),
      addLanguage: () => {},
    }) as never;
    return {
      player,
      playMock,
      currentTimeSet,
      emit: (type: string) => { for (const listener of listeners.get(type) ?? []) listener(); },
    };
  };

  const createAdapter = (): VideoJsAdapter => {
    videoJsAdapter = new VideoJsAdapter(() => catalog, vi.fn());
    return videoJsAdapter;
  };

  it('aborts the first of two consecutive loads without letting it move the second load', async () => {
    const video = document.querySelector<HTMLVideoElement>('#video_html5_api')!;
    const mock = createVideoJsPlayer(video);
    const adapter = createAdapter();
    adapter.configure(createDefaultPreferences(), clip('first', 3));

    const first = adapter.load('https://replay-video.valve.net/first.webm', clip('first', 3), new AbortController().signal);
    expect(video.classList.contains('vacnet-video-loading')).toBe(true);

    const second = adapter.load('https://replay-video.valve.net/second.webm', clip('second', 11), new AbortController().signal);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(video.classList.contains('vacnet-video-loading')).toBe(true);

    mock.emit('loadedmetadata');
    await second;
    // Only the current generation may seek: the aborted load never touches currentTime.
    expect(mock.currentTimeSet.mock.calls.map(([value]) => value)).toEqual([11]);
    expect(video.currentTime).toBe(11);
    expect(mock.playMock).toHaveBeenCalledTimes(1);
    expect(video.classList.contains('vacnet-video-loading')).toBe(false);
  });

  it('aborts an in-flight load on dispose without touching the player again', async () => {
    const video = document.querySelector<HTMLVideoElement>('#video_html5_api')!;
    const mock = createVideoJsPlayer(video);
    const adapter = createAdapter();
    adapter.configure(createDefaultPreferences(), clip('first', 3));

    const loading = adapter.load('https://replay-video.valve.net/first.webm', clip('first', 3), new AbortController().signal);
    adapter.dispose();
    videoJsAdapter = null;

    await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    expect(mock.playMock).not.toHaveBeenCalled();
    expect(mock.currentTimeSet).not.toHaveBeenCalled();
    // The aborted load must not remove the loading mask after dispose.
    expect(video.classList.contains('vacnet-video-loading')).toBe(true);
  });

  it('clears the speed overlay and its timer on dispose and recreates it afterwards', async () => {
    const video = document.querySelector<HTMLVideoElement>('#video_html5_api')!;
    createVideoJsPlayer(video);
    const adapter = createAdapter();
    adapter.configure(createDefaultPreferences(), clip('first', 3));
    const container = document.getElementById('video')!;

    adapter.handle({ type: 'change-speed', direction: 1 });
    const overlay = container.querySelector('.vacnet-speed-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay!.textContent).toBe('1.25x');

    adapter.dispose();
    expect(container.querySelector('.vacnet-speed-overlay')).toBeNull();

    // The pending fade-out timer must not fire after dispose.
    await vi.runAllTimersAsync();
    expect(overlay!.classList.contains('fade-out')).toBe(false);

    // A later speed change builds a fresh overlay.
    adapter.configure(createDefaultPreferences(), clip('first', 3));
    adapter.handle({ type: 'change-speed', direction: 1 });
    const recreated = container.querySelector('.vacnet-speed-overlay');
    expect(recreated).not.toBeNull();
    expect(recreated).not.toBe(overlay);
  });
});
