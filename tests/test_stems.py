import os
import tempfile
import threading

import numpy as np
import pytest
import soundfile as sf

from autodeck import config, jobs, library, stems
from autodeck.engine import Engine
from autodeck.library import Analysis, Song

SR = 48000


def _audio(sid, seconds=3.0):
    """A stereo 48 kHz Opus 'song': a tone on the left, a different one on the right."""
    t = np.arange(int(SR * seconds)) / SR
    y = np.stack([0.3 * np.sin(2 * np.pi * 220 * t), 0.3 * np.sin(2 * np.pi * 330 * t)], 1).astype(np.float32)
    p = library.song_dir(sid) / "audio.opus"
    p.parent.mkdir(parents=True, exist_ok=True)
    sf.write(p, y, SR, format="OGG", subtype="OPUS")
    return p


def _fake_split(monkeypatch, k=0.5):
    # No model in unit tests: "vocals" = half the mix.
    monkeypatch.setattr(stems, "_split", lambda mix: (k * mix).astype(np.float32))


def test_separate_writes_aligned_stems_next_to_the_song(tmp_library, monkeypatch):
    _fake_split(monkeypatch)
    src = _audio("aaaaaaaaaaa")
    assert not stems.has("aaaaaaaaaaa") and stems.activity("aaaaaaaaaaa") is None
    stems.separate("aaaaaaaaaaa")
    assert stems.has("aaaaaaaaaaa")
    mix, _ = sf.read(src, dtype="float32")
    v, sr_v = sf.read(stems.path("aaaaaaaaaaa", "vocals"), dtype="float32")
    inst, _ = sf.read(stems.path("aaaaaaaaaaa", "instrumental"), dtype="float32")
    assert stems.path("aaaaaaaaaaa", "vocals").parent == src.parent
    # Same length as the song, sample for sample: the stems follow the main render's time map.
    assert sr_v == SR and len(v) == len(inst) == len(mix)
    # vocals + instrumental == the song (up to Opus coding noise).
    mid = slice(SR // 2, -SR // 2)
    assert np.sqrt(np.mean((v[mid] + inst[mid] - mix[mid]) ** 2)) < 0.02
    act = stems.activity("aaaaaaaaaaa")
    assert len(act) == 3 and all(0.4 < a < 0.6 for a in act)


def test_prune_keeps_wanted_and_newest(tmp_library, monkeypatch):
    _fake_split(monkeypatch)
    ids = [f"song{i:07d}" for i in range(5)]
    for k, sid in enumerate(ids):
        _audio(sid, 1.0)
        stems.separate(sid)
        os.utime(library.song_dir(sid) / "stems.json", (1000 + k, 1000 + k))  # song0 oldest
    gone = stems.prune(keep={ids[0]}, max_songs=3)
    assert gone == 2
    # The wanted one survives though it's the oldest; then the two newest.
    assert [stems.has(s) for s in ids] == [True, False, False, True, True]
    assert (library.song_dir(ids[1]) / "audio.opus").exists()  # only stems are pruned


def _ready(i):
    return Song(id=i, title=i, channel="c", duration=100, status="ready")


def test_worker_runs_stems_only_after_the_next_songs_are_prepared(tmp_library, monkeypatch):
    pool = [_ready("on_air"), Song(id="next", title="n", channel="c", duration=100, status="queued"),
            Song(id="far", title="f", channel="c", duration=100, status="queued")]
    w = jobs.Worker(lambda: (pool, ["next"], "Any", set()), stems_wanted=lambda: ["on_air"])
    # The next song isn't ready: its download/analysis goes first, stems wait.
    assert w.next_job(pool, ["next"], "Any") == ("prep", "next")
    # Next song ready: stems for the ON AIR song beat filling the rest of the window.
    pool[1].status = "ready"
    assert w.next_job(pool, ["next"], "Any") == ("stems", "on_air")
    # Once they exist, the window carries on.
    monkeypatch.setattr(stems, "has", lambda sid: True)
    assert w.next_job(pool, ["next"], "Any") == ("prep", "far")


def test_stems_failure_is_remembered_and_never_breaks_the_worker(tmp_library, monkeypatch):
    calls = []

    def boom(sid):
        calls.append(sid)
        raise RuntimeError("model download failed")

    monkeypatch.setattr(stems, "separate", boom)
    changed = []
    w = jobs.Worker(lambda: ([], [], "Any", set()), on_change=lambda: changed.append(1),
                    stems_wanted=lambda: ["x"])
    assert w.next_job([], [], "Any") == ("stems", "x")
    w._stems("x")  # logs, doesn't raise
    assert calls == ["x"] and changed and "x" in w.stems_failed
    assert w.next_job([], [], "Any") is None  # not retried in a loop


def test_engine_wants_stems_only_for_on_air_and_the_next_few(tmp_library, monkeypatch):
    an = Analysis(version=library.ANALYSIS_VERSION, bpm=120, beats=[], downbeats=[], grid_reliable=False,
                  key=None, camelot=None, energy=[0.5] * 10, sections=[], play_start=0, play_end=10,
                  genre_guess=None, language=None)
    pool = [Song(id=f"s{i:010d}", title=f"t{i}", channel="c", duration=10, status="ready", analysis=an)
            for i in range(8)]
    eng = Engine(pool)
    eng.playing = pool[0].id
    eng.upcoming = [s.id for s in pool[1:]]
    want = eng.stems_wanted()
    assert want == [pool[0].id] + [s.id for s in pool[1:1 + config.STEMS_AHEAD]]
    st = eng.state()["stems"]
    assert set(st) == set(want) and set(st.values()) == {"preparing"}


# --- keep-aware pruning -------------------------------------------------------

def _fake_stems(sid, secs=1.0):
    """A complete, valid stem set without the model: both opus files + stems.json."""
    t = np.arange(int(SR * secs)) / SR
    y = (0.1 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    d = library.song_dir(sid)
    d.mkdir(parents=True, exist_ok=True)
    for name in stems.NAMES:
        sf.write(stems.path(sid, name), y, SR, format="OGG", subtype="OPUS")
    config.write_json_atomic(d / "stems.json", {"vocal": [0.5] * max(1, int(secs))})


def _stem_files(sid):
    return [stems.path(sid, "vocals"), stems.path(sid, "instrumental"), library.song_dir(sid) / "stems.json"]


def test_prune_beyond_40_keeps_wanted_and_deletes_oldest_others(tmp_library):
    # 42 separated songs, oldest first by stems.json mtime; three of them are wanted right now.
    ids = [f"song{i:08d}" for i in range(42)]
    for k, sid in enumerate(ids):
        _fake_stems(sid)
        os.utime(library.song_dir(sid) / "stems.json", (1000 + k, 1000 + k))  # song0 oldest
    wanted = {ids[0], ids[5], ids[41]}  # oldest, a middle one and the newest
    gone = stems.prune(keep=wanted)
    # 42 on disk, 3 protected: only the 40 cap minus 3 protected slots are deleted.
    assert gone == 42 - 40
    for sid in wanted:  # acceptance: every artefact of a wanted song survives
        assert all(p.exists() for p in _stem_files(sid))
    survivors = [sid for sid in ids if stems.has(sid)]
    assert set(survivors) > wanted and len(survivors) == 40
    # The deleted ones are the oldest non-wanted songs; the wanted oldest song (song0) is spared.
    assert ids[0] in survivors
    assert ids[1] not in survivors and ids[2] not in survivors
    # Audio of the song itself is never touched by pruning.
    _audio(ids[1])  # (re)create its song audio to show only stems were removed
    assert not stems.has(ids[1])


def test_prune_allows_temporary_overshoot_when_keep_exceeds_the_cap(tmp_library):
    ids = [f"over{i:08d}" for i in range(45)]
    for k, sid in enumerate(ids):
        _fake_stems(sid)
        os.utime(library.song_dir(sid) / "stems.json", (1000 + k, 1000 + k))
    keep = set(ids)  # the whole library is wanted right now
    assert stems.prune(keep=keep, max_songs=40) == 0
    assert all(stems.has(sid) for sid in ids)  # nothing in use is deleted, cap temporarily exceeded


def test_prune_deletes_stems_json_before_audio(tmp_library, monkeypatch):
    for sid in ("pa", "pb", "pc", "pd", "pe"):
        _fake_stems(sid)
    deleted = []
    real_unlink = type(library.song_dir("pa")).unlink

    def spy(self, missing_ok=False):
        deleted.append(self.name)
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(type(library.song_dir("pa")), "unlink", spy)
    stems.prune(keep=set(), max_songs=3)
    # At least one song is pruned; for each pruned song stems.json is the first of its files gone,
    # so has() can never observe a directory whose audio exists but whose marker was removed.
    pruned = [sid for sid in ("pa", "pb", "pc", "pd", "pe") if not stems.has(sid)]
    assert pruned
    for sid in pruned:
        names = {p.name for p in _stem_files(sid)}
        order = [n for n in deleted if n in names]
        assert order.index("stems.json") < order.index("vocals.opus")
        assert order.index("stems.json") < order.index("instrumental.opus")
        assert not any(p.exists() for p in _stem_files(sid))


def test_prune_spares_a_song_being_rendered(tmp_library):
    for sid in ("ra", "rb", "rc", "rd"):
        _fake_stems(sid)
    with stems.using("ra"):  # an engine.stem / Vocal-swap render is reading ra's files
        assert "ra" in stems.busy()
        # ra is the oldest and would be the victim at cap 3; the render keeps it, so rb goes instead.
        assert stems.prune(keep=set(), max_songs=3) == 1
        assert all(p.exists() for p in _stem_files("ra"))  # the render's files stay
        assert not stems.has("rb")
    assert "ra" not in stems.busy()  # released even though nothing raised
    # Without a render (and not in the caller's keep set) ra is prunable again at a smaller cap.
    assert stems.prune(keep=set(), max_songs=2) == 1
    assert not stems.has("ra")


# --- failure / cancellation leaves nothing half-written ------------------------

def test_failed_separation_clears_partial_files_and_has_is_false(tmp_library, monkeypatch):
    sid = "fail000001"
    _audio(sid, 1.0)
    d = library.song_dir(sid)
    # Simulate a split that wrote vocals, then died while writing the instrumental.
    def partial_write(dest, y, sr):
        if dest.name == "vocals.opus":
            fd, tmp = tempfile.mkstemp(dir=dest.parent, prefix=dest.name + ".", suffix=".opus")
            os.close(fd)
            os.replace(tmp, dest)
            return
        raise RuntimeError("ffmpeg crashed mid-encode")

    monkeypatch.setattr(stems, "_split", lambda mix: (0.5 * mix).astype(np.float32))
    monkeypatch.setattr(stems, "_write", partial_write)
    with pytest.raises(RuntimeError, match="ffmpeg crashed"):
        stems.separate(sid)
    assert not stems.has(sid) and stems.activity(sid) is None
    # No half set and no temp litter of any kind (incl. leftover mkstemp files).
    assert sorted(p.name for p in d.iterdir()) == ["audio.opus"]


def test_failed_separation_before_any_write_leaves_clean_dir(tmp_library, monkeypatch):
    sid = "fail000002"
    _audio(sid, 1.0)
    monkeypatch.setattr(stems, "_split", lambda mix: (_ for _ in ()).throw(RuntimeError("model blew up")))
    with pytest.raises(RuntimeError):
        stems.separate(sid)
    assert not stems.has(sid)
    assert sorted(p.name for p in library.song_dir(sid).iterdir()) == ["audio.opus"]
    # A later retry (model back) succeeds: the failure left nothing that poisons the retry.
    monkeypatch.setattr(stems, "_split", lambda mix: (0.5 * mix).astype(np.float32))
    stems.separate(sid)
    assert stems.has(sid) and all(p.exists() for p in _stem_files(sid))


def test_cancelled_separation_discards_its_artefacts(tmp_library, monkeypatch):
    sid = "cancel00001"
    _audio(sid, 1.0)
    monkeypatch.setattr(stems, "_split", lambda mix: (_ for _ in ()).throw(KeyboardInterrupt()))
    with pytest.raises(KeyboardInterrupt):
        stems.separate(sid)
    assert not stems.has(sid)
    assert sid not in stems.busy()
    assert sorted(p.name for p in library.song_dir(sid).iterdir()) == ["audio.opus"]


# --- separation and pruning never interleave ----------------------------------

def test_prune_waits_for_a_separation_in_flight(tmp_library, monkeypatch):
    target, filler = "insplit0001", "filler00001"
    _audio(target, 1.0)
    _fake_stems(filler)
    entered, release = threading.Event(), threading.Event()

    def slow_split(mix):
        entered.set()
        release.wait(10)  # hold _io_lock (and the separating set) until the test releases it
        return (0.5 * mix).astype(np.float32)

    monkeypatch.setattr(stems, "_split", slow_split)
    t = threading.Thread(target=stems.separate, args=(target,))
    t.start()
    assert entered.wait(10)
    assert target in stems.busy()
    done = threading.Event()
    pruned = {}

    def do_prune():
        # The real worker passes the in-flight song in its keep set; busy() protects it inside the
        # module too. While the split holds _io_lock this call blocks rather than interleaving.
        pruned["gone"] = stems.prune(keep={target}, max_songs=1)
        done.set()

    pt = threading.Thread(target=do_prune)
    pt.start()
    assert not done.wait(0.3)          # prune cannot run mid-separation
    release.set()
    t.join(10)
    assert done.wait(10)
    pt.join(10)
    assert stems.has(target)           # the freshly written set is complete and readable
    assert all(p.exists() for p in _stem_files(target))
    assert target not in stems.busy()
    # Two complete sets with a cap of one: the unrelated filler is the one pruned, never the target.
    assert not stems.has(filler) and pruned["gone"] == 1
    for name in stems.NAMES:  # the target's audio still decodes (not a truncated/locked file)
        data, sr = sf.read(stems.path(target, name))
        assert sr == SR and len(data) > 0


# --- the worker drives keep-aware pruning after a successful write -------------

def test_worker_prunes_after_write_with_the_callers_keep_set(tmp_library, monkeypatch):
    _fake_split(monkeypatch)
    _audio("w0000000001", 1.0)
    calls = []
    monkeypatch.setattr(stems, "prune", lambda keep, max_songs=stems.MAX_SONGS: calls.append(set(keep)) or 0)
    w = jobs.Worker(lambda: ([], [], "Any", set()),
                    stems_wanted=lambda: ["w0000000001"],
                    stems_keep=lambda: {"w0000000001", "rendering1"})
    w._stems("w0000000001")
    assert calls == [{"w0000000001", "rendering1"}]  # caller-computed set, after the write
    assert w.separating == set()                     # bookkeeping cleared


def test_worker_does_not_prune_after_a_failed_separation(tmp_library, monkeypatch):
    def boom(sid):
        raise RuntimeError("split failed")

    monkeypatch.setattr(stems, "separate", boom)
    pruned = []
    monkeypatch.setattr(stems, "prune", lambda keep, max_songs=stems.MAX_SONGS: pruned.append(keep) or 0)
    w = jobs.Worker(lambda: ([], [], "Any", set()), stems_wanted=lambda: ["x"])
    w._stems("x")
    assert pruned == [] and "x" in w.stems_failed and w.separating == set()


# --- the engine computes the keep set from live session state ------------------

def test_engine_stems_keep_covers_playing_upnext_separating_and_rendering(tmp_library, monkeypatch):
    an = Analysis(version=library.ANALYSIS_VERSION, bpm=120, beats=[], downbeats=[], grid_reliable=False,
                  key=None, camelot=None, energy=[0.5] * 10, sections=[], play_start=0, play_end=10,
                  genre_guess=None, language=None)
    pool = [Song(id=f"k{i:010d}", title=f"t{i}", channel="c", duration=10, status="ready", analysis=an)
            for i in range(8)]
    eng = Engine(pool)
    eng.playing = pool[0].id
    eng.upcoming = [s.id for s in pool[1:]]
    eng.worker.separating.add("separating1")
    with stems.using("rendering1"):
        keep = eng.stems_keep()
    assert pool[0].id in keep                                   # ON AIR
    assert {pool[i].id for i in range(1, 1 + config.STEMS_AHEAD)} <= keep  # Up next first few
    assert "separating1" in keep                                # split being prepared
    assert "rendering1" in keep                                 # stems being rendered
    # Songs far enough down Up next are not retained: pruning is still bounded.
    assert pool[-1].id not in keep
