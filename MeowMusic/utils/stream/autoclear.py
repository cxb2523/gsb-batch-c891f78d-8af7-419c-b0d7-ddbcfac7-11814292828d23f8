# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# This file is part of < https://github.com/Kanha-Team/MeowMusic > project,
# and is released under the "GNU v3.0 License Agreement".
# Please see < https://github.com/Kanha-Team/MeowMusic/blob/main/LICENSE >
#
# All rights reserved


import os

import config

# ---------------------------------------------------------------------------
# Reference-counted file registry
#
# ``config.autoclean`` used to be a plain list where every queue entry appended
# its file path and ``auto_clean`` removed *one* occurrence on dequeue.  That
# breaks in two ways:
#
# * a force-play pops the currently playing entry without running ``auto_clean``
#   so its reference is leaked (the file is either never deleted or, once the
#   desynced list is later manipulated, deleted while another queue still uses
#   it);
# * the same file played in two groups shares one path: releasing the reference
#   of the first group must not touch the disk file while the second group still
#   holds a reference.
#
# The registry below maps every real file path / placeholder to the number of
# queue entries currently referencing it.  A disk file is removed only when its
# last reference is released.  ``config.autoclean`` is kept in sync as a
# mirrored, de-duplicated snapshot so any external inspection keeps working.
# ---------------------------------------------------------------------------

_refs: dict[str, int] = {}

# Placeholder markers are not real on-disk files (the real file is downloaded
# later and swapped in), so they must never reach ``os.remove``.
_PLACEHOLDER_PREFIXES = ("vid_", "live_", "index_")


def _is_placeholder(path: str | None) -> bool:
    if not path:
        return True
    return any(marker in path for marker in _PLACEHOLDER_PREFIXES) or path == "index_url"


def _sync_mirror() -> None:
    """Rebuild ``config.autoclean`` from the current reference counts."""
    config.autoclean = list(_refs.keys())


def reset_registry() -> None:
    """Drop every tracked reference. Mainly used by tests."""
    _refs.clear()
    _sync_mirror()


def ref_count(file: str | None) -> int:
    """Number of queue entries currently referencing ``file``."""
    if not file:
        return 0
    return _refs.get(file, 0)


def register_file(file: str | None) -> str | None:
    """Acquire one reference on ``file``.

    Called when a queue entry is created.  Idempotent-safe: every call adds
    exactly one reference and every reference must be paired with one
    :func:`release_file` call.
    """
    if not file:
        return file
    _refs[file] = _refs.get(file, 0) + 1
    _sync_mirror()
    return file


def release_file(file: str | None) -> bool:
    """Release one reference on ``file`` and delete it when the last one goes.

    Returns ``True`` when the on-disk file was removed, ``False`` otherwise.
    Releasing an unknown / already fully released path is a tolerated no-op so
    callers never have to guard against double release themselves.
    """
    if not file:
        return False
    count = _refs.get(file, 0)
    if count == 0:
        # Unknown / already fully released path: nothing to clean up.
        return False
    last_reference = count == 1
    if last_reference:
        _refs.pop(file, None)
    else:
        _refs[file] = count - 1
    _sync_mirror()
    if last_reference and not _is_placeholder(file):
        try:
            os.remove(file)
            return True
        except OSError:
            return False
    return False


def replace_file_ref(old: str | None, new: str | None) -> str | None:
    """Atomically swap a placeholder reference for the real downloaded file.

    The old reference is released without touching the disk (it is a
    placeholder) and the new one is registered, keeping counts consistent even
    when several queues hold the same placeholder.
    """
    if old == new:
        return new
    if old and old in _refs:
        # Placeholder release: just drop the bookkeeping, never delete.
        if _refs[old] <= 1:
            _refs.pop(old)
        else:
            _refs[old] -= 1
    if new:
        _refs[new] = _refs.get(new, 0) + 1
    _sync_mirror()
    return new


async def auto_clean(popped) -> bool:
    """Release the file reference held by one dequeued queue entry.

    Accepts either a queue-entry dict (``{"file": ...}``) or a bare path so
    existing call sites and tests can use it interchangeably.
    """
    if popped is None:
        return False
    if isinstance(popped, dict):
        rem = popped.get("file")
    else:
        rem = popped
    try:
        return release_file(rem)
    except Exception:
        return False


async def clean_queue_files(items) -> int:
    """Release every reference held by the given queue entries.

    Used when a whole queue is wiped (stop / reload / inactive-chat reset).
    Files still referenced by another chat's queue are kept on disk.
    Returns the number of files physically removed.
    """
    removed = 0
    for item in list(items or []):
        if await auto_clean(item):
            removed += 1
    return removed
