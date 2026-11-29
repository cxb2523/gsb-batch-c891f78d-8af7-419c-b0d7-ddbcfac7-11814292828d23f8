"""
Tests for closing a canvas while an asynchronous (bitmap) presentation is
in flight, and for the idempotency of the close flow.

These tests deliberately avoid the wgpu library: the asynchronous
present/awaitable machinery and the image downloader are exercised with small
fake objects that mimic the relevant parts of the wgpu-py API.
"""

import time

import numpy as np
import pytest

from rendercanvas.base import BaseCanvasGroup, BaseRenderCanvas
from rendercanvas.contexts.basecontext import BaseContext
from rendercanvas.contexts.wgpucontext import ImageDownloader, WgpuContextToBitmap
from rendercanvas.offscreen import OffscreenRenderCanvas, StubLoop

from testutils import run_tests


# %% Helpers / fakes


class FakeAwaitable:
    """Mimics the thenable returned by wgpu's buffer.map_async()."""

    def __init__(self, buffer=None):
        self._buffer = buffer
        self._callbacks = []
        self.resolved = False

    def then(self, callback):
        self._callbacks.append(callback)

    def resolve(self):
        if self.resolved:
            return
        self.resolved = True
        if self._buffer is not None and self._buffer.map_state == "pending":
            self._buffer.map_state = "mapped"
        for callback in list(self._callbacks):
            callback(self)
        self._callbacks.clear()

    def sync_wait(self):
        self.resolve()


class FakeBuffer:
    """Mimics the bits of a wgpu GPUBuffer used by the ImageDownloader."""

    def __init__(self, size):
        self.size = size
        self.map_state = "unmapped"
        self.unmapped = False
        self.released = False
        self._awaitable = None

    def map_async(self, mode, offset, size):
        self.map_state = "pending"
        self._awaitable = FakeAwaitable(self)
        return self._awaitable

    def unmap(self):
        self.map_state = "unmapped"
        self.unmapped = True

    def read_mapped(self, copy=True):
        return np.zeros(self.size, dtype=np.uint8)

    def _release(self):
        self.released = True


class FakeCommandEncoder:
    def copy_texture_to_buffer(self, source, destination, size):
        pass

    def finish(self):
        return object()


class FakeQueue:
    def __init__(self):
        self.submitted = 0

    def submit(self, command_buffers):
        self.submitted += 1


class FakeDevice:
    def __init__(self):
        self.queue = FakeQueue()
        self.buffers = []

    def create_buffer(self, label, size, usage):
        buffer = FakeBuffer(size)
        self.buffers.append(buffer)
        return buffer

    def create_command_encoder(self):
        return FakeCommandEncoder()


class FakeTexture:
    def __init__(self, size=(4, 3, 1), format="rgba8unorm"):
        self.size = size
        self.format = format
        self.released = False

    def _release(self):
        self.released = True


class AsyncBitmapContext:
    """A minimal context whose presentation resolves asynchronously."""

    _context_name = "AsyncBitmapContext"

    def __init__(self):
        self._is_closed = False
        self.closed_count = 0

    def _rc_set_size_dict(self, size_info):
        pass

    def _rc_present(self, *, force_sync=False):
        if force_sync:
            return {"method": "skip"}
        return {"method": "async", "awaitable": FakeAwaitable()}

    def _rc_close(self):
        self.closed_count += 1
        self._is_closed = True


class AsyncCanvasGroup(BaseCanvasGroup):
    pass


class AsyncCanvas(BaseRenderCanvas):
    """A loop-less canvas presenting through an async fake context."""

    _rc_canvas_group = AsyncCanvasGroup(None)

    def __init__(self):
        super().__init__()
        self._present_to_screen = False
        self._canvas_context = AsyncBitmapContext()
        self._size_info.set_physical_size(8, 6, 1)
        self.presented = []

    def _rc_get_present_info(self, present_methods):
        return {"method": "bitmap", "formats": ["rgba-u8"]}

    def _rc_present_bitmap(self, *, data, format, **kwargs):
        self.presented.append((data, format))


def _make_wgpu_bitmap_context(texture=None, downloader=None):
    """Build a WgpuContextToBitmap without running its wgpu-dependent __init__."""
    present_info = {"method": "bitmap", "formats": ["rgba-u8"]}
    context = WgpuContextToBitmap.__new__(WgpuContextToBitmap, present_info)
    BaseContext.__init__(context, present_info)
    context._config = None
    context._texture = texture
    context._downloader = downloader
    return context


def _make_pending_download(downloader, texture=None):
    texture = texture or FakeTexture()
    action = downloader.initiate_download(texture, None)
    assert action.is_pending()
    return texture, action, downloader._buffer, downloader._awaitable


# %% Canvas-level close / async-present interleaving


def test_close_discards_late_async_present():
    canvas = AsyncCanvas()
    context = canvas._canvas_context

    # Initiate an asynchronous presentation, like the bitmap wgpu path does.
    result = context._rc_present()
    awaitable = result["awaitable"]
    awaitable.then(canvas._finish_present)
    assert not awaitable.resolved

    # The download has not completed yet. Close the canvas in the meantime.
    canvas.close()
    assert canvas.get_closed()
    assert canvas._canvas_context is None  # context is dropped
    assert context.closed_count == 1

    # The in-flight download now completes. Its completion callback must be a
    # safe no-op: the closed canvas/present-path must not be touched.
    late_result = {
        "method": "bitmap",
        "data": np.zeros((6, 8, 4), np.uint8),
        "format": "rgba-u8",
    }
    canvas._finish_present(late_result)
    assert canvas.presented == []  # the frame was discarded

    # And the GPU promise itself resolving later does nothing harmful either.
    awaitable.resolve()
    assert canvas.presented == []


def test_close_is_idempotent_and_rc_close_runs_once():
    canvas = AsyncCanvas()
    context = canvas._canvas_context

    canvas.close()
    canvas.close()
    canvas.close()

    assert canvas.get_closed()
    # The context's _rc_close (analog of the native _rc_close contract) runs once.
    assert context.closed_count == 1


def test_closed_canvas_rejects_new_draw_and_present():
    canvas = AsyncCanvas()

    called = []

    def draw_frame():
        called.append(True)

    canvas.request_draw(draw_frame)
    canvas.force_draw()  # still open: accepted (no error)

    canvas.close()

    # No new drawing or presenting is accepted after close.
    canvas.request_draw(draw_frame)
    canvas.force_draw()
    canvas._draw_and_present(force_sync=False)
    canvas._draw_and_present(force_sync=True)
    assert called == [True]

    # Getting a new context is refused too.
    with pytest.raises(RuntimeError):
        canvas.get_context("bitmap")


def test_get_context_same_instance_and_mutual_exclusion_still_holds():
    canvas = OffscreenRenderCanvas()

    context = canvas.get_context("bitmap")
    assert canvas.get_context("bitmap") is context
    assert canvas.get_bitmap_context() is context

    with pytest.raises(RuntimeError):
        canvas.get_context("wgpu")

    canvas.close()
    assert canvas.get_closed()


def test_offscreen_canvas_close_end_to_end_is_idempotent():
    canvas = OffscreenRenderCanvas()
    context = canvas.get_context("bitmap")
    bitmap = np.zeros((4, 4, 4), np.uint8)
    context.set_bitmap(bitmap)

    # The normal path still produces an array matching the input.
    result = canvas.draw()
    assert isinstance(result, np.ndarray)
    assert np.all(result == bitmap)

    # Close, repeatedly. None of these may raise.
    canvas.close()
    canvas.close()
    assert canvas.get_closed()
    assert canvas._canvas_context is None
    assert context._is_closed

    # A late bitmap present against the closed canvas must be discarded.
    canvas._rc_present_bitmap(data=bitmap, format="rgba-u8")
    assert canvas._last_image is result  # not overwritten


# %% BitmapContext close cleanup


def test_bitmap_context_close_clears_bitmap_and_blocks_set_bitmap():
    canvas = OffscreenRenderCanvas()
    context = canvas.get_context("bitmap")

    bitmap = np.zeros((4, 4, 4), np.uint8)
    context.set_bitmap(bitmap)
    assert context._bitmap_and_format is not None

    canvas.close()

    # The bitmap buffer is released on close.
    assert context._bitmap_and_format is None
    assert context._is_closed

    # A closed context no longer accepts a bitmap.
    with pytest.raises(RuntimeError):
        context.set_bitmap(bitmap)

    # Closing again does not error.
    context._rc_close()
    canvas.close()


# %% ImageDownloader close / in-flight cancellation (pure-python fakes)


def test_downloader_close_cancels_inflight_and_releases_buffer():
    device = FakeDevice()
    downloader = ImageDownloader(device, 0)

    _texture, action, buffer, awaitable = _make_pending_download(downloader)

    # The buffer is mapping while the download is in flight.
    assert buffer.map_state == "pending"

    downloader.close()

    # The pending map is settled and the buffer is unmapped then released.
    assert awaitable.resolved
    assert buffer.map_state == "unmapped"
    assert buffer.released
    assert downloader._buffer is None
    assert downloader._action is None
    assert downloader._awaitable is None

    # The action is canceled and its callbacks detached, so a late resolve is a no-op.
    assert not action.is_pending()
    assert action._callbacks == []
    action.resolve()  # must not raise, and must not produce a bitmap result

    # Idempotent.
    downloader.close()
    assert downloader._is_closed


def test_downloader_close_without_inflight_download():
    device = FakeDevice()
    downloader = ImageDownloader(device, 0)
    downloader.close()
    downloader.close()
    assert downloader._is_closed


def test_downloader_blocks_new_downloads_after_close():
    device = FakeDevice()
    downloader = ImageDownloader(device, 0)
    downloader.close()

    texture = FakeTexture()
    with pytest.raises(RuntimeError):
        downloader.initiate_download(texture, None)
    with pytest.raises(RuntimeError):
        downloader.do_sync_download(texture, None)


def test_downloader_late_completion_after_close_is_safe():
    device = FakeDevice()
    downloader = ImageDownloader(device, 0)

    _texture, action, buffer, awaitable = _make_pending_download(downloader)

    # Register a stand-in for the canvas' completion callback.
    delivered = []
    action.then(lambda result: delivered.append(result))

    downloader.close()

    # The GPU promise resolving after the close must not deliver anything and
    # must not raise. (sync_wait already resolved it during close, so these are
    # idempotent no-ops.)
    awaitable.resolve()
    action.resolve()
    assert delivered == []
    assert buffer.map_state == "unmapped"


# %% WgpuContextToBitmap close wiring (no wgpu needed)


def test_wgpu_bitmap_context_close_cancels_downloader_and_drops_texture():
    device = FakeDevice()
    texture = FakeTexture()
    downloader = ImageDownloader(device, 0)
    context = _make_wgpu_bitmap_context(texture, downloader)

    # Put an in-flight download in place.
    _, action, buffer, _ = _make_pending_download(downloader, texture)

    context._rc_close()
    assert context._is_closed
    assert texture.released  # texture released
    assert context._texture is None
    assert downloader._is_closed  # downloader closed
    assert buffer.released
    assert context._downloader is None
    assert not action.is_pending()

    # Idempotent: the texture/downloader are not touched a second time.
    context._rc_close()
    assert texture.released


def test_wgpu_bitmap_context_present_skips_after_close():
    device = FakeDevice()
    texture = FakeTexture()
    downloader = ImageDownloader(device, 0)
    context = _make_wgpu_bitmap_context(texture, downloader)

    context._rc_close()
    assert context._rc_present() == {"method": "skip"}
    assert context._rc_present(force_sync=True) == {"method": "skip"}


# %% Scheduler cooperation: cancel a frame waiting on an in-flight present


class SchedulerAsyncCanvas(BaseRenderCanvas):
    """A canvas with a scheduler, presenting through an async fake context."""

    _rc_canvas_group = AsyncCanvasGroup(StubLoop())

    def __init__(self):
        super().__init__(max_fps=100, update_mode="ondemand")
        self._present_to_screen = False
        self._canvas_context = AsyncBitmapContext()
        self._size_info.set_physical_size(8, 6, 1)
        self.presented = []

    def _get_scheduler(self):
        # Name-mangled scheduler on BaseRenderCanvas.
        return self._BaseRenderCanvas__scheduler

    def _rc_get_present_info(self, present_methods):
        return {"method": "bitmap", "formats": ["rgba-u8"]}

    def _rc_present_bitmap(self, *, data, format, **kwargs):
        self.presented.append((data, format))


def test_scheduler_frame_waiting_on_async_present_is_cancelled_on_close():
    canvas = SchedulerAsyncCanvas()
    scheduler = canvas._get_scheduler()
    assert scheduler is not None

    def draw_frame():
        pass

    canvas.request_draw(draw_frame)

    # Drive the loop (with real wall-clock delays, since the StubLoop only
    # processes callbacks whose time has come) until a draw has been initiated
    # and the scheduler is blocked waiting on the asynchronous present event.
    loop = canvas._rc_canvas_group.get_loop()
    for _ in range(50):
        loop.run()
        if scheduler._ready_for_present is not None:
            break
        time.sleep(0.01)
    assert scheduler._ready_for_present is not None

    # The presentation is still in flight when we close.
    canvas.close()
    assert canvas.get_closed()

    # Closing released the scheduler's wait event, so the task is not stuck.
    assert scheduler._ready_for_present is None
    assert not scheduler._draw_requested

    # Pumping the loop afterwards must not raise or start new draws.
    for _ in range(5):
        time.sleep(0.01)
        loop.run()
    assert canvas.presented == []


if __name__ == "__main__":
    run_tests(globals())
