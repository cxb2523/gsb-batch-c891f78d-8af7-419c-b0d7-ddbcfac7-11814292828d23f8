# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# Queue / force-play / cross-group integration tests.
#
# These drive the real put_queue / auto_clean / clean_queue_files code with
# the real in-memory db (MeowMusic.misc.db) and real files under tmp_path.

import os

import pytest

from MeowMusic.misc import db
from MeowMusic.utils.stream.autoclear import (
    auto_clean,
    clean_queue_files,
    ref_count,
)
from MeowMusic.utils.stream.queue import put_queue, remove_queue_entry


pytestmark = pytest.mark.asyncio


async def _add(chat_id, file, title="Song", vidid="v1", forceplay=None):
    return await put_queue(
        chat_id,
        chat_id,
        file,
        title,
        "03:20",
        "@user",
        vidid,
        1,
        "audio",
        forceplay=forceplay,
    )


async def test_normal_append_then_dequeue_deletes_only_when_refs_gone(
    registry, tmp_track
):
    chat = 100
    f1, f2 = tmp_track("a.ogg"), tmp_track("b.ogg")
    await _add(chat, f1, vidid="a")
    await _add(chat, f2, vidid="b")

    assert [e["file"] for e in db[chat]] == [f1, f2]
    assert ref_count(f1) == 1 and ref_count(f2) == 1

    popped = db[chat].pop(0)
    await auto_clean(popped)
    assert not os.path.exists(f1)          # first song cleaned
    assert os.path.exists(f2)              # second still queued

    await clean_queue_files(db[chat])      # simulate /stop on the rest
    db[chat] = []
    assert not os.path.exists(f2)
    assert ref_count(f1) == 0 and ref_count(f2) == 0


async def test_forceplay_replaces_current_song_and_settles_its_file(
    registry, tmp_track
):
    """Force insert must release the replaced entry's ref, not leak it."""
    chat = 200
    old = tmp_track("old.ogg")
    queued = tmp_track("queued.ogg")
    new = tmp_track("new.ogg")

    await _add(chat, old, vidid="old")
    await _add(chat, queued, vidid="queued")

    # Simulate Meow.force_stop_stream: pop the current entry and settle it.
    popped = db[chat].pop(0)
    await auto_clean(popped)
    assert not os.path.exists(old)            # replaced song fully settled

    # New force-played entry goes to the front; previously queued song stays.
    await _add(chat, new, vidid="new", forceplay=True)
    assert [e["file"] for e in db[chat]] == [new, queued]
    assert os.path.exists(new) and os.path.exists(queued)
    assert ref_count(old) == 0

    await clean_queue_files(db[chat])
    db[chat] = []
    assert not os.path.exists(new)
    assert not os.path.exists(queued)


async def test_forceplay_does_not_touch_shared_file_of_other_group(
    registry, tmp_track
):
    """Same file in two groups: force stop in one must not delete the file."""
    shared = tmp_track("shared.ogg")
    chat_a, chat_b = 300, 301

    await _add(chat_a, shared, vidid="shared")
    await _add(chat_b, shared, vidid="shared")
    assert ref_count(shared) == 2

    # Group A force-stops its current entry.
    popped = db[chat_a].pop(0)
    await auto_clean(popped)
    assert os.path.exists(shared)             # group B still playing it
    assert ref_count(shared) == 1

    # Group B finishes -> last reference releases the disk file.
    popped_b = db[chat_b].pop(0)
    await auto_clean(popped_b)
    assert not os.path.exists(shared)


async def test_remove_queue_entry_rolls_back_file_reference(registry, tmp_track):
    chat = 400
    path = tmp_track("rollback.ogg")
    entry = await _add(chat, path)
    assert ref_count(path) == 1

    ok = await remove_queue_entry(chat, entry)
    assert ok is True
    assert db[chat] == []
    assert ref_count(path) == 0
    assert not os.path.exists(path)

    # Removing an unknown entry is a safe no-op.
    assert await remove_queue_entry(chat, {"file": "nope"}) is False


async def test_clean_queue_after_reset_leaves_no_residual_files(
    registry, tmp_track
):
    """The reported bug: wipe queue, then no file may be left on disk."""
    chat = 500
    files = [tmp_track(f"song{i}.ogg") for i in range(3)]
    for i, path in enumerate(files):
        await _add(chat, path, vidid=f"v{i}")

    # clean_queue_files is the exact helper used by stop/reload/idle reset.
    await clean_queue_files(db.get(chat))
    db[chat] = []

    for path in files:
        assert not os.path.exists(path), f"residual file left behind: {path}"
    assert all(ref_count(p) == 0 for p in files)
