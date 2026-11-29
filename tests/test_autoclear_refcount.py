# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# Unit tests for the reference-counted file registry in
# MeowMusic/utils/stream/autoclear.py.  No Telegram / network involved.

import os

import pytest

from MeowMusic.utils.stream import autoclear
from MeowMusic.utils.stream.autoclear import (
    auto_clean,
    clean_queue_files,
    ref_count,
    register_file,
    release_file,
    replace_file_ref,
)


pytestmark = pytest.mark.asyncio


async def test_single_reference_deletes_file_on_release(registry, tmp_track):
    path = tmp_track("one.ogg")
    register_file(path)
    assert ref_count(path) == 1
    assert os.path.exists(path)

    removed = release_file(path)

    assert removed is True
    assert not os.path.exists(path)
    assert ref_count(path) == 0


async def test_shared_file_survives_until_last_reference(registry, tmp_track):
    """Same path referenced by two groups: only the last release deletes."""
    path = tmp_track("shared.ogg")
    register_file(path)  # group A
    register_file(path)  # group B
    assert ref_count(path) == 2

    assert release_file(path) is False  # group A ends, file must stay
    assert os.path.exists(path)
    assert ref_count(path) == 1

    assert release_file(path) is True  # group B ends, now safe to delete
    assert not os.path.exists(path)


async def test_placeholder_paths_are_never_removed(registry):
    for placeholder in ("vid_abc123", "live_xyz", "index_url"):
        register_file(placeholder)
        assert release_file(placeholder) is False
        assert ref_count(placeholder) == 0


async def test_release_unknown_path_is_safe_noop(registry):
    # Double release / releasing something never registered must not raise.
    assert release_file("never-registered.ogg") is False
    await auto_clean(None)
    await auto_clean({"file": None})


async def test_auto_clean_accepts_entry_dict_and_bare_path(registry, tmp_track):
    path = tmp_track("entry.ogg")
    register_file(path)
    await auto_clean({"file": path, "title": "whatever"})
    assert not os.path.exists(path)


async def test_replace_placeholder_keeps_counts_consistent(registry, tmp_track):
    placeholder = "vid_dQw4w9WgXcQ"
    real = tmp_track("real.ogg")
    register_file(placeholder)
    replace_file_ref(placeholder, real)

    assert ref_count(placeholder) == 0
    assert ref_count(real) == 1
    assert os.path.exists(real)

    release_file(real)
    assert not os.path.exists(real)


async def test_replace_placeholder_shared_by_two_queues(registry, tmp_track):
    """Two queues hold the same vid_ placeholder; one resolves it to a file."""
    placeholder = "vid_shared"
    real = tmp_track("shared-real.ogg")
    register_file(placeholder)
    register_file(placeholder)

    replace_file_ref(placeholder, real)
    # One placeholder reference remains for the other queue, one real ref now.
    assert ref_count(placeholder) == 1
    assert ref_count(real) == 1

    # The second queue drops its placeholder (e.g. a force stop) - no disk hit.
    release_file(placeholder)
    assert os.path.exists(real)
    release_file(real)
    assert not os.path.exists(real)


async def test_clean_queue_files_releases_each_entry_once(registry, tmp_track):
    a = tmp_track("a.ogg")
    b = tmp_track("b.ogg")
    shared = tmp_track("shared.ogg")
    for path in (a, b, shared):
        register_file(path)
    register_file(shared)  # extra reference held by another group's queue

    removed = await clean_queue_files(
        [
            {"file": a},
            {"file": b},
            {"file": shared},
            {"file": "index_url"},
        ]
    )

    assert not os.path.exists(a)
    assert not os.path.exists(b)
    assert os.path.exists(shared)  # still referenced elsewhere
    assert ref_count(shared) == 1
    assert removed == 2  # a and b physically removed, shared/index were not


async def test_mirror_list_stays_in_sync(registry, tmp_track):
    """config.autoclean remains a de-duplicated snapshot for external readers."""
    import config

    path = tmp_track("mirror.ogg")
    register_file(path)
    register_file(path)
    assert config.autoclean.count(path) == 1  # de-duplicated snapshot
    release_file(path)
    assert path in config.autoclean
    release_file(path)
    assert path not in config.autoclean
