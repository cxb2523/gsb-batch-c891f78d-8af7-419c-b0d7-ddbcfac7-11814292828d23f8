# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# End-to-end tests for MeowMusic.utils.stream.stream.stream().
#
# Telegram (app, Meow.join_call), the downloader (YouTube.download) and the
# thumbnail service are all faked, so the tests run fully offline.  Real files
# are created under tmp_path to prove the reference-count / auto-clean logic
# keeps disk state consistent with the queue.

import os

import pytest

from MeowMusic.core import call as call_module
from MeowMusic.misc import db
from MeowMusic.utils import database
from MeowMusic.utils.exceptions import AssistantErr
from MeowMusic.utils.stream import autoclear
from MeowMusic.utils.stream.stream import stream


pytestmark = pytest.mark.asyncio


class _FakeMystic:
    async def edit_text(self, *a, **k):
        return None

    async def delete(self):
        return None


class _FakePhoto:
    pass


def _strings():
    # Minimal subset of the i18n keys touched by the code paths under test.
    return {
        "play_14": "download failed",
        "play_19": "playlist",
        "play_20": "position",
        "play_21": "added {0} {1}",
        "queue_4": "queued {0} {1} {2} {3}",
        "stream_1": "{0} {1} {2} {3}",
        "stream_2": "{0}",
        "str_3": "live failed",
        "CLOSE_BUTTON": "close",
    }


@pytest.fixture
def fakes(monkeypatch, tmp_path, registry):
    """Wire faked collaborators into the stream module and call module."""
    from MeowMusic.utils.stream import stream as stream_module

    join_calls = []
    force_stops = []
    downloads = []

    def make_track(vidid, *, fail=False):
        if fail:
            async def _raise(*a, **k):
                raise RuntimeError("simulated download failure")

            return _raise
        path = tmp_path / f"{vidid}.ogg"
        path.write_bytes(b"media")

        async def _download(*a, **k):
            downloads.append(vidid)
            return str(path), True  # direct=True -> real path goes in queue

        return _download

    async def fake_join_call(chat_id, original_chat_id, link, **kwargs):
        join_calls.append({"chat_id": chat_id, "link": link})
        if getattr(fake_join_call, "fail_next", False):
            fake_join_call.fail_next = False
            raise AssistantErr("simulated join failure")

    fake_join_call.fail_next = False

    async def fake_force_stop(chat_id, settle=True):
        force_stops.append(chat_id)
        check = db.get(chat_id)
        if check:
            popped = check.pop(0)
            if settle:
                await autoclear.auto_clean(popped)

    async def fake_get_thumb(vidid):
        return "thumb-url"

    class _FakeApp:
        username = "fake_bot"

        async def send_photo(self, *a, **k):
            return _FakePhoto()

        async def send_message(self, *a, **k):
            return _FakePhoto()

    monkeypatch.setattr(stream_module.Meow, "join_call", fake_join_call)
    monkeypatch.setattr(call_module.Meow, "join_call", fake_join_call)
    monkeypatch.setattr(
        stream_module.Meow, "force_stop_stream", fake_force_stop
    )
    monkeypatch.setattr(stream_module, "get_thumb", fake_get_thumb)
    monkeypatch.setattr(stream_module, "app", _FakeApp())
    # inline/play.py reads the package-level app for its button URLs.
    import MeowMusic

    monkeypatch.setattr(MeowMusic.app, "username", "fake_bot", raising=False)
    monkeypatch.setattr(stream_module.Carbon, "generate", _fake_carbon())

    database.active.clear()
    database.activevideo.clear()

    return types_holder(join_calls, force_stops, downloads, make_track)


def types_holder(join_calls, force_stops, downloads, make_track):
    class _Holder:
        pass

    h = _Holder()
    h.join_calls = join_calls
    h.force_stops = force_stops
    h.downloads = downloads
    h.make_track = make_track
    return h


def _fake_carbon():
    async def _generate(*a, **k):
        return "carbon"

    return _generate


def _yt_result(vidid="vid01", title="My Song"):
    return {
        "link": f"https://www.youtube.com/watch?v={vidid}",
        "vidid": vidid,
        "title": title,
        "duration_min": "03:20",
        "thumb": "thumb",
    }


async def test_youtube_normal_play_then_append_and_cleanup(
    fakes, monkeypatch, tmp_path
):
    chat = 1000
    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download",
        fakes.make_track("first"),
    )
    await stream(
        _strings(),
        _FakeMystic(),
        1,
        _yt_result("first"),
        chat,
        "@u",
        chat,
        streamtype="youtube",
    )
    # First track starts immediately and registers one file reference.
    first_file = db[chat][0]["file"]
    assert os.path.exists(first_file)
    assert autoclear.ref_count(first_file) == 1
    assert len(fakes.join_calls) == 1

    # Chat is now active: a second request is appended, no new join_call.
    database.active.append(chat)
    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download",
        fakes.make_track("second"),
    )
    await stream(
        _strings(),
        _FakeMystic(),
        1,
        _yt_result("second", "Another"),
        chat,
        "@u",
        chat,
        streamtype="youtube",
    )
    assert len(db[chat]) == 2
    assert len(fakes.join_calls) == 1  # appended, not restarted

    # Simulate natural track-end dequeue (change_stream) then /stop.
    await autoclear.auto_clean(db[chat].pop(0))
    await autoclear.clean_queue_files(db[chat])
    db[chat] = []
    assert not os.path.exists(first_file)
    assert not os.path.exists(str(tmp_path / "second.ogg"))


async def test_forceplay_settles_old_song_before_registering_new(
    fakes, monkeypatch
):
    chat = 2000
    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download",
        fakes.make_track("old"),
    )
    await stream(
        _strings(),
        _FakeMystic(),
        1,
        _yt_result("old", "Old Song"),
        chat,
        "@u",
        chat,
        streamtype="youtube",
    )
    old_file = db[chat][0]["file"]
    assert os.path.exists(old_file)

    # Force play a new track.
    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download",
        fakes.make_track("new"),
    )
    await stream(
        _strings(),
        _FakeMystic(),
        1,
        _yt_result("new", "New Song"),
        chat,
        "@u",
        chat,
        streamtype="youtube",
        forceplay=True,
    )

    assert fakes.force_stops == [chat]
    new_file = db[chat][0]["file"]
    assert new_file != old_file
    assert not os.path.exists(old_file)   # replaced entry fully settled
    assert os.path.exists(new_file)       # new entry registered + playing
    assert autoclear.ref_count(old_file) == 0
    assert autoclear.ref_count(new_file) == 1
    assert len(fakes.join_calls) == 2


async def test_same_song_in_two_groups_shares_until_last_release(
    fakes, monkeypatch, tmp_path
):
    # Both groups "download" to the same cached path (mirrors the downloader's
    # cache-by-video-id behaviour).
    shared = tmp_path / "cached.ogg"
    shared.write_bytes(b"media")

    async def shared_download(*a, **k):
        return str(shared), True

    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download", shared_download
    )

    chat_a, chat_b = 3000, 3001
    await stream(
        _strings(), _FakeMystic(), 1, _yt_result("dup"),
        chat_a, "@u", chat_a, streamtype="youtube",
    )
    await stream(
        _strings(), _FakeMystic(), 1, _yt_result("dup"),
        chat_b, "@u", chat_b, streamtype="youtube",
    )
    assert autoclear.ref_count(str(shared)) == 2

    # Group A ends its playback: the shared file must survive for group B.
    await autoclear.auto_clean(db[chat_a].pop(0))
    assert os.path.exists(shared)
    assert autoclear.ref_count(str(shared)) == 1

    # Group B ends: last reference releases the file.
    await autoclear.auto_clean(db[chat_b].pop(0))
    assert not os.path.exists(shared)


async def test_download_failure_raises_and_leaves_no_state(fakes, monkeypatch):
    chat = 4000
    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download",
        fakes.make_track("x", fail=True),
    )
    with pytest.raises(AssistantErr):
        await stream(
            _strings(), _FakeMystic(), 1, _yt_result("boom"),
            chat, "@u", chat, streamtype="youtube",
        )
    # Nothing was enqueued, no join attempted, no reference registered.
    assert db.get(chat) in (None, [])
    assert fakes.join_calls == []
    assert not autoclear._refs


async def test_join_failure_rolls_back_enqueued_file(fakes, monkeypatch):
    chat = 5000
    monkeypatch.setattr(
        "MeowMusic.utils.stream.stream.YouTube.download",
        fakes.make_track("joinfail"),
    )
    # The enqueue happens before join_call; force the join to blow up.
    from MeowMusic.utils.stream import stream as stream_module

    stream_module.Meow.join_call.fail_next = True

    with pytest.raises(AssistantErr):
        await stream(
            _strings(), _FakeMystic(), 1, _yt_result("joinfail"),
            chat, "@u", chat, streamtype="youtube",
        )

    # The rolled-back entry is gone and the downloaded file is reclaimed.
    assert db.get(chat) in (None, [])
    leftover = list(autoclear._refs.keys())
    assert leftover == []
    track = fakes.join_calls  # join was attempted once then rolled back
    assert len(track) == 1


async def test_clean_whole_queue_leaves_no_residual_files(
    fakes, monkeypatch, tmp_path
):
    chat = 6000
    for idx, vid in enumerate(("q1", "q2", "q3")):
        monkeypatch.setattr(
            "MeowMusic.utils.stream.stream.YouTube.download",
            fakes.make_track(vid),
        )
        if idx == 0:
            await stream(
                _strings(), _FakeMystic(), 1, _yt_result(vid, vid),
                chat, "@u", chat, streamtype="youtube",
            )
            database.active.append(chat)  # rest get queued
        else:
            await stream(
                _strings(), _FakeMystic(), 1, _yt_result(vid, vid),
                chat, "@u", chat, streamtype="youtube",
            )

    assert len(db[chat]) == 3
    on_disk = sorted(p.name for p in tmp_path.glob("*.ogg"))
    assert on_disk == ["q1.ogg", "q2.ogg", "q3.ogg"]

    # /stop path: clean_queue_files then reset the queue.
    await autoclear.clean_queue_files(db.get(chat))
    db[chat] = []
    assert list(tmp_path.glob("*.ogg")) == []
    assert not autoclear._refs
