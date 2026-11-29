"""Tests for how the parsing queue feeds the m3u8 playlist state."""
import queue

import pytest

from onthespot import runtimedata
from onthespot.otsconfig import config
from onthespot.worker import utility as utility_module
from onthespot.worker.utility import ParsingQueueProcessor, PlayListMaker


@pytest.fixture(autouse=True)
def clean_runtime_state():
    runtimedata.playlist_m3u_queue.clear()
    runtimedata.playlist_m3u_done.clear()
    runtimedata.downloaded_data.clear()
    runtimedata.cancelled.clear()
    runtimedata.unavailable.clear()
    yield
    runtimedata.playlist_m3u_queue.clear()
    runtimedata.playlist_m3u_done.clear()
    runtimedata.downloaded_data.clear()
    runtimedata.cancelled.clear()
    runtimedata.unavailable.clear()


class _Signal:
    def __init__(self):
        self.events = []

    def emit(self, *args):
        self.events.append(args)


def _song(track_id):
    return {
        'track': {
            'id': track_id,
            'name': f'Track {track_id}',
            'explicit': False,
            'artists': [{'name': 'Artist'}],
        }
    }


def _processor(monkeypatch, tmp_path):
    monkeypatch.setitem(config._Config__config, 'download_root', str(tmp_path))
    monkeypatch.setitem(config._Config__config, 'create_m3u_playlists', True)
    monkeypatch.setitem(config._Config__config, 'parsing_acc_sn', 1)
    monkeypatch.setitem(config._Config__config, 'accounts', [['user', 'premium', 0, 'uuid']])
    monkeypatch.setattr(utility_module, 'get_playlist_data',
                        lambda session, playlist_id: ('Playlist', 'Owner', '', 'url'))
    monkeypatch.setattr(utility_module, 'get_tracks_from_playlist',
                        lambda session, playlist_id: [_song('t1'), _song('t2')])
    monkeypatch.setattr(utility_module, 'session_pool', {'uuid': object()})

    processor = ParsingQueueProcessor()
    processor.progress = _Signal()
    processor.enqueue = _Signal()
    # Parsing a single playlist then blocking on the next queue item.
    processor.setup(queue.Queue())
    return processor


def test_parsing_marks_playlist_complete_only_after_all_tracks(monkeypatch, tmp_path):
    processor = _processor(monkeypatch, tmp_path)
    item = {'media_type': 'playlist', 'media_id': 'pl1', 'data': {'hide_dialogs': True}}

    processor._ParsingQueueProcessor__queue.put(item)
    # Process exactly one item: run() loops forever, so call the body once by
    # feeding the queue and stopping right after with a sentinel.
    stop_after_one = {'done': False}

    def fake_get():
        if stop_after_one['done']:
            raise SystemExit
        stop_after_one['done'] = True
        return item

    monkeypatch.setattr(processor._ParsingQueueProcessor__queue, 'get', fake_get)
    with pytest.raises(SystemExit):
        processor.run()

    entry = runtimedata.playlist_m3u_queue['pl1']
    assert entry['complete'] is True
    assert entry['tracks'] == ['t1', 't2']
    # Two tracks were enqueued.
    assert len(processor.enqueue.events) == 2


def test_reparsing_playlist_does_not_duplicate_tracks(monkeypatch, tmp_path):
    processor = _processor(monkeypatch, tmp_path)
    item = {'media_type': 'playlist', 'media_id': 'pl1', 'data': {'hide_dialogs': True}}

    calls = {'n': 0}

    def fake_get():
        calls['n'] += 1
        if calls['n'] > 2:
            raise SystemExit
        return item

    monkeypatch.setattr(processor._ParsingQueueProcessor__queue, 'get', fake_get)
    with pytest.raises(SystemExit):
        processor.run()

    assert runtimedata.playlist_m3u_queue['pl1']['tracks'] == ['t1', 't2']


def test_already_generated_playlist_is_not_parsed_again(monkeypatch, tmp_path):
    processor = _processor(monkeypatch, tmp_path)
    runtimedata.playlist_m3u_done.add('pl1')
    item = {'media_type': 'playlist', 'media_id': 'pl1', 'data': {'hide_dialogs': True}}

    calls = {'n': 0}

    def fake_get():
        calls['n'] += 1
        if calls['n'] > 1:
            raise SystemExit
        return item

    monkeypatch.setattr(processor._ParsingQueueProcessor__queue, 'get', fake_get)
    with pytest.raises(SystemExit):
        processor.run()

    assert 'pl1' not in runtimedata.playlist_m3u_queue
    # The tracks were still enqueued for download, just not tracked for m3u8.
    assert len(processor.enqueue.events) == 2


def test_parser_and_maker_end_to_end(monkeypatch, tmp_path):
    """Parse a playlist, simulate downloads/unavailable, then build the m3u8."""
    processor = _processor(monkeypatch, tmp_path)
    item = {'media_type': 'playlist', 'media_id': 'pl1', 'data': {'hide_dialogs': True}}

    calls = {'n': 0}

    def fake_get():
        calls['n'] += 1
        if calls['n'] > 1:
            raise SystemExit
        return item

    monkeypatch.setattr(processor._ParsingQueueProcessor__queue, 'get', fake_get)
    with pytest.raises(SystemExit):
        processor.run()

    maker = PlayListMaker()
    # Nothing downloaded yet.
    assert maker.build_playlist('pl1') is False
    m3u_path = runtimedata.playlist_m3u_queue['pl1']['filename']

    runtimedata.downloaded_data['t1'] = {'media_path': 'C:/music/t1.ogg', 'media_name': 'One'}
    runtimedata.unavailable.add('t2')
    assert maker.build_playlist('pl1') is True

    with open(m3u_path, encoding='UTF-8') as f:
        content = f.read()
    assert 'C:/music/t1.ogg' in content
    assert '#EXTM3U' in content
    assert content.count('#EXTINF') == 1
