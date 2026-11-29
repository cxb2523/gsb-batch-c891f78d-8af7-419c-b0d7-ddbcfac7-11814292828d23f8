"""Test bootstrap for onTheSpot.

The application depends on a handful of packages that are not needed to test
the download/cancellation/playlist bookkeeping (librespot, music_tag, winsdk,
showinfm, ...). They are replaced by small stubs so the worker modules can be
imported locally without a real Spotify account or the GUI dependencies being
installed.
"""
import os
import sys
import tempfile
import types
from pathlib import Path

# Keep configuration/logs written by the application out of the real user
# profile. This has to happen before ``onthespot`` is imported, since its
# config module resolves ``~`` while being imported.
_TEST_HOME = tempfile.mkdtemp(prefix='onthespot-test-home-')
os.environ['HOME'] = _TEST_HOME
os.environ['USERPROFILE'] = _TEST_HOME

SRC = Path(__file__).resolve().parent.parent / 'src'
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))


def _install_stub(name):
    module = sys.modules.get(name)
    if module is None:
        module = types.ModuleType(name)
        sys.modules[name] = module
    return module


def _install_dependency_stubs():
    for name in [
        'librespot',
        'librespot.core',
        'librespot.audio',
        'librespot.audio.decoders',
        'librespot.metadata',
        'librespot.session',
        'music_tag',
        'showinfm',
        'winsdk',
        'winsdk.windows',
        'winsdk.windows.media',
        'winsdk.windows.media.control',
    ]:
        _install_stub(name)

    decoders = sys.modules['librespot.audio.decoders']

    class AudioQuality:
        HIGH = 1
        VERY_HIGH = 2

    decoders.AudioQuality = AudioQuality
    decoders.VorbisOnlyAudioQuality = lambda quality: quality

    class _Id:
        def __init__(self, value):
            self.value = value

        @staticmethod
        def from_base62(value):
            return _Id(value)

    sys.modules['librespot.metadata'].TrackId = _Id
    sys.modules['librespot.metadata'].EpisodeId = _Id
    sys.modules['librespot.core'].Session = object
    sys.modules['music_tag'].load_file = lambda filename: {}
    sys.modules['showinfm'].show_in_file_manager = lambda path: None
    sys.modules['winsdk.windows.media.control'].GlobalSystemMediaTransportControlsSessionManager = object


_install_dependency_stubs()
