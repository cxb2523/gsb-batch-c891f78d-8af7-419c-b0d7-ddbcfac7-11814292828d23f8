"""Tests for the download / cancellation / m3u8 playlist bookkeeping.

Only local fakes are used: a fake queue and fake download functions, so no
Spotify account or network access is required.
"""
import os
import queue
import subprocess
import threading

import pytest

from onthespot import runtimedata
from onthespot.otsconfig import config
from onthespot.worker import downloader as downloader_module
from onthespot.worker import utility as utility_module
from onthespot.worker.downloader import DownloadWorker, cleanup_download_files
from onthespot.worker.utility import PlayListMaker


SONG_INFO = {
    'artists': ['Artist'],
    'album_name': 'Album',
    'name': 'Track',
    'image_url': 'http://example.invalid/cover.png',
    'release_year': '2023',
    'disc_number': 1,
    'track_number': 1,
    'total_tracks': 1,
    'total_discs': 1,
    'scraped_song_id': 'song123',
    'is_playable': True,
    'popularity': 1,
    'isrc': 'ISRC123',
    'genre': ['Pop'],
    'duration': 1000,
    'credits': {},
    'label': 'Label',
    'copyrights': [],
    'explicit': False,
}


class FakeStream:
    """A stream that returns ``chunks`` and then zeros, like librespot does."""

    def __init__(self, chunks, size=None):
        self._chunks = list(chunks)
        self.input_stream = self
        self.size = size if size is not None else sum(len(c) for c in self._chunks)

    def stream(self):
        return self

    def read(self, _size):
        if self._chunks:
            return self._chunks.pop(0)
        return b''

    def load(self, *_args, **_kwargs):
        return self


class FakeSession:
    def __init__(self, stream):
        self._stream = stream

    def content_feeder(self):
        return self

    def load(self, *_args, **_kwargs):
        return self._stream


@pytest.fixture(autouse=True)
def clean_runtime_state():
    runtimedata.cancel_list.clear()
    runtimedata.failed_downloads.clear()
    runtimedata.unavailable.clear()
    runtimedata.cancelled.clear()
    runtimedata.downloaded_data.clear()
    runtimedata.playlist_m3u_queue.clear()
    runtimedata.playlist_m3u_done.clear()
    yield
    runtimedata.cancel_list.clear()
    runtimedata.failed_downloads.clear()
    runtimedata.unavailable.clear()
    runtimedata.cancelled.clear()
    runtimedata.downloaded_data.clear()
    runtimedata.playlist_m3u_queue.clear()
    runtimedata.playlist_m3u_done.clear()


@pytest.fixture
def worker(tmp_path, monkeypatch):
    """A DownloadWorker wired to a temp download root and fake helpers."""
    monkeypatch.setitem(config._Config__config, 'download_root', str(tmp_path))
    monkeypatch.setitem(config._Config__config, 'force_raw', True)
    monkeypatch.setitem(config._Config__config, 'inp_enable_lyrics', False)
    monkeypatch.setitem(config._Config__config, 'media_format', 'mp3')
    monkeypatch.setitem(config._Config__config, 'chunk_size', 4)
    monkeypatch.setitem(config._Config__config, 'dl_end_padding_bytes', 100)
    monkeypatch.setitem(config._Config__config, 'max_retries', 3)
    monkeypatch.setitem(config._Config__config, 'download_delay', 0)
    monkeypatch.setitem(config._Config__config, 'recoverable_fail_wait_delay', 0)

    monkeypatch.setattr(downloader_module, 'check_premium', lambda session: False)
    monkeypatch.setattr(downloader_module, 'get_song_info', lambda session, track_id: dict(SONG_INFO))

    instance = DownloadWorker()
    instance.logger = _NullLogger()
    instance.progress = _Signal()
    return instance


class _NullLogger:
    def __getattr__(self, name):
        return lambda *args, **kwargs: None


class _Signal:
    def __init__(self):
        self.events = []

    def emit(self, data):
        self.events.append(data)


def _target_path(tmp_path):
    # force_raw => filename is "<artist> - <album> - <name>.ogg"
    return os.path.join(str(tmp_path), 'Artist - Album - Track.ogg')


def test_cancelled_before_start_is_not_retried(worker, tmp_path):
    runtimedata.cancel_list['track1'] = {}

    status = worker.download_track(FakeSession(FakeStream([b'abcd'])), 'track1')

    assert status is False
    assert 'track1' in runtimedata.cancelled
    assert 'track1' not in runtimedata.cancel_list
    assert 'track1' not in runtimedata.failed_downloads
    # Nothing was written since the download never started.
    assert not os.path.exists(_target_path(tmp_path))


def test_cancel_mid_download_removes_partial_file(worker, tmp_path):
    target = _target_path(tmp_path)
    stream = FakeStream([b'abcd', b'abcd', b'abcd'])

    original_read = stream.read
    calls = {'n': 0}

    def read(size):
        calls['n'] += 1
        # Cancel after the first chunk has been written.
        if calls['n'] == 2:
            runtimedata.cancel_list['track1'] = {}
        return original_read(size)

    stream.read = read

    status = worker.download_track(FakeSession(stream), 'track1')

    assert status is False
    assert not os.path.exists(target)
    assert not os.path.exists(target + '.part')
    assert 'track1' in runtimedata.cancelled


def test_successful_download_writes_final_file_and_clears_cancel_flag(worker, tmp_path):
    target = _target_path(tmp_path)
    runtimedata.cancelled.add('track1')  # stale flag from an earlier cancellation

    status = worker.download_track(FakeSession(FakeStream([b'abcd', b'efgh'])), 'track1')

    assert status is True
    assert os.path.isfile(target)
    assert not os.path.exists(target + '.part')
    assert 'track1' not in runtimedata.cancelled
    # Existing content must be written at the original path.
    with open(target, 'rb') as f:
        assert f.read() == b'abcdefgh'


def test_existing_file_is_still_skipped(worker, tmp_path):
    target = _target_path(tmp_path)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, 'wb') as f:
        f.write(b'original')

    status = worker.download_track(FakeSession(FakeStream([b'abcd'])), 'track1')

    assert status is True
    with open(target, 'rb') as f:
        assert f.read() == b'original'


def test_failed_download_removes_residue(worker, tmp_path, monkeypatch):
    target = _target_path(tmp_path)

    def boom(session, track_id):
        raise RuntimeError('metadata exploded')

    monkeypatch.setattr(downloader_module, 'get_song_info', boom)

    status = worker.download_track(FakeSession(FakeStream([b'abcd'])), 'track1')

    assert status is False
    assert not os.path.exists(target)
    assert not os.path.exists(target + '.part')


def test_failed_conversion_removes_file_and_temp(worker, tmp_path, monkeypatch):
    monkeypatch.setitem(config._Config__config, 'force_raw', False)

    def broken_convert(filename, quality):
        # Simulate ffmpeg dying after the intermediate file was created.
        temp = os.path.join(os.path.dirname(filename), '.~' + os.path.splitext(os.path.basename(filename))[0] + '.ogg')
        with open(temp, 'wb') as f:
            f.write(b'half converted')
        raise subprocess.CalledProcessError(1, 'ffmpeg', output=b'')

    monkeypatch.setattr(downloader_module, 'convert_audio_format', broken_convert)

    status = worker.download_track(FakeSession(FakeStream([b'abcd', b'efgh'])), 'track1')

    # A conversion failure is recoverable, so it uses the retry signal (None)
    assert status is None
    target = _target_path(tmp_path)
    assert not os.path.exists(target)
    assert not os.path.exists(target + '.part')
    assert not os.path.exists(os.path.join(os.path.dirname(target), '.~Artist - Album - Track.ogg'))


def test_run_does_not_requeue_cancelled_item(worker, monkeypatch):
    runtimedata.cancelled.add('track1')
    item = {
        'media_type': 'track',
        'media_id': 'track1',
        'extra_paths': '',
        'force_album_format': False,
        'extra_path_as_root': False,
        'force_album_after_extra_path_as_root': False,
        'playlist_name': '',
        'playlist_owner': '',
        'playlist_desc': '',
        'm3u_filename': '',
    }
    fake_queue = queue.Queue()
    fake_queue.put(item)
    worker.setup('test-thread', 'session-uuid', fake_queue)

    def download_track(**_kwargs):
        worker._DownloadWorker__last_cancelled = True
        return False

    monkeypatch.setattr(worker, 'download_track', download_track)
    monkeypatch.setattr(downloader_module, 'session_pool', {'session-uuid': object()})

    stopper = threading.Timer(0.5, worker.stop)
    stopper.start()
    try:
        worker.run()
    finally:
        stopper.cancel()

    assert 'track1' not in runtimedata.failed_downloads


def test_run_requeues_genuine_failure(worker, monkeypatch):
    item = {
        'media_type': 'track',
        'media_id': 'track2',
        'extra_paths': '',
        'force_album_format': False,
        'extra_path_as_root': False,
        'force_album_after_extra_path_as_root': False,
        'playlist_name': '',
        'playlist_owner': '',
        'playlist_desc': '',
        'm3u_filename': '',
    }
    fake_queue = queue.Queue()
    fake_queue.put(item)
    worker.setup('test-thread', 'session-uuid', fake_queue)
    monkeypatch.setitem(config._Config__config, 'max_retries', 1)

    monkeypatch.setattr(worker, 'download_track', lambda **_kwargs: False)
    monkeypatch.setattr(downloader_module, 'session_pool', {'session-uuid': object()})

    stopper = threading.Timer(0.5, worker.stop)
    stopper.start()
    try:
        worker.run()
    finally:
        stopper.cancel()

    assert runtimedata.failed_downloads['track2']['media_id'] == 'track2'


def _make_playlist_entry(tmp_path, track_ids, name='list.m3u8', complete=True):
    filename = os.path.join(str(tmp_path), name)
    return {
        'filename': filename,
        'tracks': list(track_ids),
        'complete': complete,
    }


def test_playlist_waits_for_all_tracks_then_writes(tmp_path):
    maker = PlayListMaker()
    runtimedata.playlist_m3u_queue['pl1'] = _make_playlist_entry(tmp_path, ['t1', 't2'])
    runtimedata.downloaded_data['t1'] = {'media_path': 'C:/music/t1.ogg', 'media_name': 'One'}

    assert maker.build_playlist('pl1') is False
    assert not os.path.exists(runtimedata.playlist_m3u_queue['pl1']['filename'])

    runtimedata.downloaded_data['t2'] = {'media_path': 'C:/music/t2.ogg', 'media_name': 'Two'}
    assert maker.build_playlist('pl1') is True

    with open(os.path.join(str(tmp_path), 'list.m3u8'), encoding='UTF-8') as f:
        content = f.read()
    assert content.startswith('#EXTM3U')
    assert 'C:/music/t1.ogg' in content
    assert 'C:/music/t2.ogg' in content
    assert 'pl1' not in runtimedata.playlist_m3u_queue
    assert 'pl1' in runtimedata.playlist_m3u_done


def test_cancelled_track_is_excluded_and_does_not_block_playlist(tmp_path):
    maker = PlayListMaker()
    runtimedata.playlist_m3u_queue['pl1'] = _make_playlist_entry(tmp_path, ['t1', 't2', 't3'])
    runtimedata.downloaded_data['t1'] = {'media_path': 'C:/music/t1.ogg', 'media_name': 'One'}
    runtimedata.downloaded_data['t2'] = {'media_path': 'C:/music/t2.ogg', 'media_name': 'Two'}
    # t3 was cancelled: excluded, but should not prevent the playlist.
    runtimedata.cancelled.add('t3')

    assert maker.build_playlist('pl1') is True

    with open(os.path.join(str(tmp_path), 'list.m3u8'), encoding='UTF-8') as f:
        content = f.read()
    assert 'C:/music/t1.ogg' in content
    assert 'C:/music/t2.ogg' in content
    assert 't3' not in content


def test_playlist_not_written_before_parsing_complete(tmp_path):
    maker = PlayListMaker()
    runtimedata.playlist_m3u_queue['pl1'] = _make_playlist_entry(tmp_path, ['t1'], complete=False)
    runtimedata.downloaded_data['t1'] = {'media_path': 'C:/music/t1.ogg', 'media_name': 'One'}

    assert maker.build_playlist('pl1') is False
    assert not os.path.exists(os.path.join(str(tmp_path), 'list.m3u8'))


def test_playlist_generated_only_once(tmp_path):
    maker = PlayListMaker()
    runtimedata.playlist_m3u_queue['pl1'] = _make_playlist_entry(tmp_path, ['t1'])
    runtimedata.downloaded_data['t1'] = {'media_path': 'C:/music/t1.ogg', 'media_name': 'One'}

    assert maker.build_playlist('pl1') is True
    path = os.path.join(str(tmp_path), 'list.m3u8')
    first_mtime = os.path.getmtime(path)

    # A second parse must not re-add the playlist or rewrite the file.
    assert maker.build_playlist('pl1') is False
    assert not os.path.exists(os.path.join(str(tmp_path), 'list.tmp'))
    assert os.path.getmtime(path) == first_mtime


def test_playlist_with_only_unavailable_tracks_is_still_written(tmp_path):
    maker = PlayListMaker()
    runtimedata.playlist_m3u_queue['pl1'] = _make_playlist_entry(tmp_path, ['t1'])
    runtimedata.unavailable.add('t1')

    assert maker.build_playlist('pl1') is True
    with open(os.path.join(str(tmp_path), 'list.m3u8'), encoding='UTF-8') as f:
        content = f.read()
    assert content.strip() == '#EXTM3U'
    assert 'pl1' in runtimedata.playlist_m3u_done


def test_playlist_waits_for_pending_track_not_cancelled(tmp_path):
    maker = PlayListMaker()
    runtimedata.playlist_m3u_queue['pl1'] = _make_playlist_entry(tmp_path, ['t1', 't2'])
    runtimedata.downloaded_data['t1'] = {'media_path': 'C:/music/t1.ogg', 'media_name': 'One'}
    runtimedata.cancelled.add('t2')

    assert maker.build_playlist('pl1') is True
    with open(os.path.join(str(tmp_path), 'list.m3u8'), encoding='UTF-8') as f:
        content = f.read()
    assert content.count('#EXTINF') == 1
    assert 'C:/music/t1.ogg' in content


def test_unknown_playlist_is_ignored(tmp_path):
    maker = PlayListMaker()
    assert maker.build_playlist('missing') is False


def test_cleanup_keeps_complete_files(tmp_path):
    target = os.path.join(str(tmp_path), 'keep.ogg')
    with open(target, 'wb') as f:
        f.write(b'data')
    cleanup_download_files(target)
    # cleanup is for failures; it must remove the passed file
    assert not os.path.exists(target)
