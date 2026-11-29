# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# Tests for the real Call.force_stop_stream settle flag and the Call._clear_
# queue wipe, with the pytgcalls assistant / database layer faked out.

import os

import pytest

from MeowMusic.core import call as call_module
from MeowMusic.misc import db
from MeowMusic.utils.stream import autoclear
from MeowMusic.utils.stream.queue import put_queue


pytestmark = pytest.mark.asyncio


class _FakeAssistant:
    def __init__(self):
        self.left = []

    async def leave_call(self, chat_id, close=False):
        self.left.append(chat_id)


@pytest.fixture
def call_fakes(monkeypatch, registry):
    assistant = _FakeAssistant()

    async def fake_group_assistant(self, chat_id):
        return assistant

    async def _noop(*a, **k):
        return None

    monkeypatch.setattr(
        call_module, "group_assistant", fake_group_assistant
    )
    monkeypatch.setattr(call_module, "delete_old_message", _noop)
    monkeypatch.setattr(call_module, "remove_active_chat", _noop)
    monkeypatch.setattr(call_module, "remove_active_video_chat", _noop)
    return assistant


async def _enqueue(chat_id, path, vidid):
    await put_queue(
        chat_id, chat_id, path, "Song", "01:00", "@u", vidid, 1, "audio"
    )


async def test_force_stop_settles_current_entry_but_keeps_queue(
    call_fakes, tmp_track
):
    chat = 700
    current = tmp_track("current.ogg")
    nxt = tmp_track("next.ogg")
    await _enqueue(chat, current, "cur")
    await _enqueue(chat, nxt, "nxt")

    await call_module.Meow.force_stop_stream(chat)  # settle defaults to True

    # Current entry was popped and its file released; the queue tail survives.
    assert [e["file"] for e in db[chat]] == [nxt]
    assert not os.path.exists(current)
    assert os.path.exists(nxt)
    assert autoclear.ref_count(current) == 0
    assert autoclear.ref_count(nxt) == 1
    assert chat in call_fakes.left


async def test_force_stop_without_settle_keeps_reference_bookkeeping(
    call_fakes, tmp_track
):
    """settle=False preserves the legacy pop-only behaviour for internal use."""
    chat = 701
    current = tmp_track("keepref.ogg")
    await _enqueue(chat, current, "k")

    await call_module.Meow.force_stop_stream(chat, settle=False)

    assert db[chat] == []
    # The reference intentionally remains registered (caller owns settlement).
    assert autoclear.ref_count(current) == 1
    assert os.path.exists(current)
    autoclear.release_file(current)  # cleanup so the fixture stays balanced


async def test_force_stop_shared_file_does_not_delete_other_groups_copy(
    call_fakes, tmp_track
):
    shared = tmp_track("shared-call.ogg")
    chat_a, chat_b = 702, 703
    await _enqueue(chat_a, shared, "sh")
    await _enqueue(chat_b, shared, "sh")
    assert autoclear.ref_count(shared) == 2

    await call_module.Meow.force_stop_stream(chat_a)

    assert os.path.exists(shared)
    assert autoclear.ref_count(shared) == 1
    # Wiping the second group releases the final reference and deletes.
    await call_module.Meow.force_stop_stream(chat_b)
    assert not os.path.exists(shared)


async def test_clear_wipes_queue_and_reclaims_every_unique_file(
    call_fakes, tmp_track
):
    chat = 704
    paths = [tmp_track(f"c{i}.ogg") for i in range(3)]
    for i, path in enumerate(paths):
        await _enqueue(chat, path, f"id{i}")

    await call_module._clear_(chat)

    assert db[chat] == []
    assert all(not os.path.exists(p) for p in paths)
    assert not autoclear._refs
