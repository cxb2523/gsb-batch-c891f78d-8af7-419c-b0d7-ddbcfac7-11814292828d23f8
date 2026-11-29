# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# Acceptance test harness for the queue / reference-count / auto-clean rewrite.
#
# These tests never touch real Telegram or any external download service:
# the heavy third-party packages that are not installed in this environment
# are replaced with in-memory stubs *before* the project modules are imported,
# and every network-touching collaborator (join_call, YouTube.download, ...)
# is faked inside the tests themselves.

import sys
import types
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def _install_module(name: str, module: types.ModuleType) -> types.ModuleType:
    sys.modules[name] = module
    return module


class _Auto:
    """Recursive stub: any attribute access / call / subscript succeeds.

    Mirrors an enum member, a class, a function or a collection well enough
    for import-time and light runtime use in the modules under test.
    """

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        obj = _Auto()
        setattr(self, name, obj)
        return obj

    def __call__(self, *args, **kwargs):
        return _Auto()

    def __getitem__(self, name):
        return _Auto()

    def __await__(self):
        async def _result():
            return _Auto()

        return _result().__await__()


class _AutoModule(types.ModuleType):
    """Module stand-in that hands out a fresh auto-stub for any attribute.

    ``from pyrogram.types import Message`` style imports therefore always
    succeed without enumerating every name the bot uses.
    """

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        obj = _Auto()
        setattr(self, name, obj)
        return obj


def _auto_module(name: str) -> _AutoModule:
    return _install_module(name, _AutoModule(name))


# --------------------------------------------------------------------------
# pyrogram (config.py needs pyrogram.filters.user at import time)
# --------------------------------------------------------------------------
_pyrogram = _AutoModule("pyrogram")
class _Filter:
    """Supports the filter algebra (``&``, ``|``, ``~``) used in plugins."""

    def __and__(self, other):
        return self

    __rand__ = __and__

    def __or__(self, other):
        return self

    __ror__ = __or__

    def __invert__(self):
        return self

    def __call__(self, *args, **kwargs):
        return self


class _FilterUser(_Filter):
    pass


class _FilterModule(_AutoModule):
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        obj = _Filter()
        setattr(self, name, obj)
        return obj


_pyrogram_filters = _FilterModule("pyrogram.filters")
_pyrogram_filters.user = _FilterUser
_pyrogram.filters = _pyrogram_filters

_pyrogram_types = _AutoModule("pyrogram.types")


class InlineKeyboardMarkup:  # minimal stand-in used by stream.py
    def __init__(self, inline_keyboard=None):
        self.inline_keyboard = inline_keyboard


class InlineKeyboardButton:
    def __init__(self, text=None, *args, **kwargs):
        self.text = text


_pyrogram_types.InlineKeyboardMarkup = InlineKeyboardMarkup
_pyrogram_types.InlineKeyboardButton = InlineKeyboardButton
_pyrogram.types = _pyrogram_types

_pyrogram_enums = _AutoModule("pyrogram.enums")
_pyrogram_enums.MessageEntityType = types.SimpleNamespace(
    URL="url", TEXT_LINK="text_link"
)
_pyrogram.enums = _pyrogram_enums


class _Client:
    def __init__(self, *args, **kwargs):
        pass

    def __getattr__(self, name):
        # Decorator registrations such as @app.on_message(...) in plugins.
        def _decorator(*args, **kwargs):
            def _wrap(func=None):
                return func

            return _wrap

        return _decorator


_pyrogram.Client = _Client

_install_module("pyrogram", _pyrogram)
_install_module("pyrogram.filters", _pyrogram_filters)
_install_module("pyrogram.types", _pyrogram_types)
_install_module("pyrogram.enums", _pyrogram_enums)
_install_module("pyrogram.emoji", _AutoModule("pyrogram.emoji"))
_auto_module("pyrogram.errors")
_auto_module("pyrogram.raw")

# --------------------------------------------------------------------------
# heroku3 (imported at module scope by MeowMusic/misc.py)
# --------------------------------------------------------------------------
_heroku3 = types.ModuleType("heroku3")
_heroku3.from_key = lambda *a, **k: (_ for _ in ()).throw(
    RuntimeError("heroku stubbed in tests")
)
_install_module("heroku3", _heroku3)

# --------------------------------------------------------------------------
# Third-party API clients pulled in by MeowMusic/__init__.py / platforms
# --------------------------------------------------------------------------
_safone = _AutoModule("SafoneAPI")
_safone.SafoneAPI = type("SafoneAPI", (), {})
_install_module("SafoneAPI", _safone)

_py_yt = _AutoModule("py_yt")
_install_module("py_yt", _py_yt)

_yt_dlp = _AutoModule("yt_dlp")


class _YoutubeDL:
    def __init__(self, *args, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


_yt_dlp.YoutubeDL = _YoutubeDL
_install_module("yt_dlp", _yt_dlp)

_spotipy = _AutoModule("spotipy")
_install_module("spotipy", _spotipy)
_spotipy_oauth = _AutoModule("spotipy.oauth2")
_install_module("spotipy.oauth2", _spotipy_oauth)
_spotipy.oauth2 = _spotipy_oauth

_ysp = _AutoModule("youtubesearchpython")
_ysp_future = _AutoModule("youtubesearchpython.__future__")
_install_module("youtubesearchpython", _ysp)
_install_module("youtubesearchpython.__future__", _ysp_future)
_ysp.__future__ = _ysp_future

# --------------------------------------------------------------------------
# pytgcalls / ntgcalls (core/call.py)
# --------------------------------------------------------------------------
_pytg = _AutoModule("pytgcalls")


class _PyTgCalls:
    def __init__(self, client=None):
        self.client = client


_pytg.PyTgCalls = _PyTgCalls
_install_module("pytgcalls", _pytg)
_pytg_exc = _AutoModule("pytgcalls.exceptions")
for _exc in ("NoActiveGroupCall", "NoAudioSourceFound"):
    setattr(_pytg_exc, _exc, type(_exc, (Exception,), {}))
_install_module("pytgcalls.exceptions", _pytg_exc)
_pytg.exceptions = _pytg_exc

_pytg_session = _AutoModule("pytgcalls.pytgcalls_session")
_pytg_session.PyTgCallsSession = type(
    "PyTgCallsSession", (), {"notice_displayed": True}
)
_install_module("pytgcalls.pytgcalls_session", _pytg_session)
_pytg.pytgcalls_session = _pytg_session

_pytg_types = _AutoModule("pytgcalls.types")


class _Flags:
    REQUIRED = "required"
    AUTO_DETECT = "auto"
    IGNORE = "ignore"


class _MediaStream:
    Flags = _Flags

    def __init__(self, *args, **kwargs):
        pass


_pytg_types.MediaStream = _MediaStream
_pytg_types.GroupCallConfig = type("GroupCallConfig", (), {})
_pytg_types.AudioQuality = types.SimpleNamespace(HIGH="high")
_pytg_types.VideoQuality = types.SimpleNamespace(HD_720p="720p")
_pytg_types.StreamEnded = _AutoModule("pytgcalls.types.StreamEnded")
_pytg_types.StreamEnded.Type = types.SimpleNamespace(AUDIO="audio")
_pytg_types.ChatUpdate = _AutoModule("pytgcalls.types.ChatUpdate")
_pytg_types.ChatUpdate.Status = types.SimpleNamespace(
    KICKED="kicked", LEFT_GROUP="left", CLOSED_VOICE_CHAT="closed"
)
_install_module("pytgcalls.types", _pytg_types)
_pytg.types = _pytg_types

_ntg = _AutoModule("ntgcalls")
_ntg.ConnectionNotFound = type("ConnectionNotFound", (Exception,), {})
_ntg.TelegramServerError = type("TelegramServerError", (Exception,), {})
_install_module("ntgcalls", _ntg)

# --------------------------------------------------------------------------
# MeowMusic.core.mongo: permissive async stand-in, no live database
# --------------------------------------------------------------------------
class _AnyCollection:
    def __getattr__(self, name):
        async def _coro(*args, **kwargs):
            return None

        def _method(*args, **kwargs):
            return _AnyCollection()

        return _method

    def __getitem__(self, name):
        return _AnyCollection()

    def __call__(self, *args, **kwargs):
        return _AnyCollection()

    def __await__(self):
        async def _result():
            return None

        return _result().__await__()


class _AnyDB:
    def __getattr__(self, name):
        return _AnyCollection()

    def __getitem__(self, name):
        return _AnyCollection()


_mongo_pkg = types.ModuleType("MeowMusic.core.mongo")
_mongo_pkg.mongodb = _AnyDB()
_install_module("MeowMusic.core.mongo", _mongo_pkg)


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------
@pytest.fixture
def registry():
    """Fresh reference-count registry + fresh queue db + autoclean mirror."""
    from MeowMusic.misc import db
    from MeowMusic.utils.stream import autoclear

    autoclear.reset_registry()
    db.clear()
    yield autoclear
    autoclear.reset_registry()
    db.clear()


@pytest.fixture
def tmp_track(tmp_path):
    """Create a real, empty-on-disk 'downloaded' track file and return it."""

    def _make(name: str = "track.ogg"):
        path = tmp_path / name
        path.write_bytes(b"fake-media-payload")
        return str(path)

    return _make
