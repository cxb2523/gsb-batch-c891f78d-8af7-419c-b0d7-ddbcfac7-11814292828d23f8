"""
Test the close() semantics, especially the interleaving with async presents.

When the present-method is 'bitmap', the image is downloaded asynchronously.
The draw() call (or the scheduler) may be followed by a close() before that
download has completed. These tests cover that the canvas then safely ignores
the late completion, and that closing is idempotent and releases resources
exactly once.
"""

import time

import numpy as np
import pytest

from testutils import can_use_wgpu_lib, run_tests

from rendercanvas.base import BaseCanvasGroup, BaseRenderCanvas
from rendercanvas.contexts import BaseContext, BitmapContext
from rendercanvas.offscreen import OffscreenRenderCanvas, StubLoop


class StubGroup(BaseCanvasGroup):
    pass


class FakeAsyncAwaitable:
    """Mimics the awaitable returned by an async present (like AsyncImageDownloadAction)."""

    def __init__(self):
        self.callbacks = []
        self.cancelled = False

    def then(self, callback):
        if self.cancelled:
            return
        self.callbacks.append(callback)

    def cancel(self):
        self.cancelled = True
        self.callbacks = []

    def resolve(self):
        """Simulate the async download completing."""
        if self.cancelled:
            return None
        result = {
            "method": "bitmap",
            "data": np.zeros((2, 2, 4), np.uint8),
            "format": "rgba-u8",
        }
        callbacks, self.callbacks = self.callbacks, []
        for callback in callbacks:
            callback(result)
        return result


class FakeAsyncContext(BaseContext):
    """A context that presents asynchronously."""

    present_methods = ["bitmap"]

    def __init__(self, present_info):
        super().__init__(present_info)
        self.close_count = 0
        self.present_count = 0
        self.awaitables = []

    def _rc_present(self, *, force_sync=False):
        assert not force_sync
        self.present_count += 1
        awaitable = FakeAsyncAwaitable()
        self.awaitables.append(awaitable)
        return {"method": "async", "awaitable": awaitable}

    def _close_resources(self):
        self.close_count += 1


class AsyncCanvas(BaseRenderCanvas):
    _rc_canvas_group = StubGroup(None)

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._size_info.set_physical_size(10, 10, 1.0)
        self.presented = []
        self.paint_requests = 0
        self.rc_close_count = 0
        self._present_to_screen = False

    def _rc_get_present_info(self, present_methods):
        return {"method": "bitmap", "formats": ["rgba-u8"]}

    def _rc_present_bitmap(self, *, data, format, **kwargs):
        self.presented.append((data, format))

    def _rc_request_paint(self):
        self.paint_requests += 1

    def _rc_close(self):
        self.rc_close_count += 1


def make_async_canvas():
    canvas = AsyncCanvas()
    context = FakeAsyncContext({"method": "bitmap", "formats": ["rgba-u8"]})
    context._rc_set_size_dict(canvas._size_info)
    canvas._canvas_context = context
    canvas.request_draw(lambda: None)
    return canvas, context


# %% Close after an async present was initiated, but before it completes.


def test_close_while_present_in_flight_discards_late_result():
    canvas, context = make_async_canvas()

    canvas._draw_and_present(force_sync=False)
    assert context.present_count == 1
    awaitable = context.awaitables[0]

    # Close while the download is still in flight.
    canvas.close()
    assert canvas.get_closed()

    # The late completion must be harmless: no present, no paint.
    awaitable.resolve()
    assert canvas.presented == []
    assert canvas.paint_requests == 0


def test_close_does_not_break_normal_async_present():
    canvas, context = make_async_canvas()

    canvas._draw_and_present(force_sync=False)
    assert context.present_count == 1

    # Normal case: the download completes before the canvas is closed.
    context.awaitables[0].resolve()
    assert len(canvas.presented) == 1
    assert canvas.paint_requests == 1

    canvas.close()


def test_late_finish_present_after_close_is_ignored():
    canvas, _context = make_async_canvas()

    canvas._draw_and_present(force_sync=False)
    canvas.close()

    # Even if a present result is fed to the canvas after closing, it is dropped.
    canvas._finish_present(
        {"method": "bitmap", "data": np.zeros((2, 2, 4), np.uint8), "format": "rgba-u8"}
    )
    assert canvas.presented == []
    assert canvas.paint_requests == 0


# %% Idempotency.


def test_close_is_idempotent():
    canvas, context = make_async_canvas()

    canvas.close()
    canvas.close()
    canvas.close()

    assert canvas.get_closed()
    assert canvas.rc_close_count == 1
    assert context.close_count == 1


def test_context_close_is_idempotent():
    context = BitmapContext({"method": "bitmap", "formats": ["rgba-u8"]})

    # The base context tracks the closed state, and _close_resources runs once.
    calls = []
    original = context._close_resources

    def counting():
        calls.append(1)
        original()

    context._close_resources = counting

    context._rc_close()
    context._rc_close()
    context._rc_close()

    assert len(calls) == 1
    assert context.is_closed


def test_drawing_after_close_is_ignored():
    canvas, context = make_async_canvas()

    canvas.close()
    assert canvas.get_closed()

    # Neither request_draw nor force_draw accepts new work.
    canvas.request_draw(lambda: None)
    canvas.force_draw()
    assert context.present_count == 0

    # Getting a context on a closed canvas is an error (and does not recreate one).
    with pytest.raises(RuntimeError):
        canvas.get_context("bitmap")


# %% Bitmap context specifics.


def test_closed_bitmap_context_ignores_set_bitmap():
    canvas = OffscreenRenderCanvas()
    context = canvas.get_bitmap_context()
    context.set_bitmap(np.zeros((4, 4, 4), np.uint8))
    assert context._bitmap_and_format is not None

    context._rc_close()
    assert context.is_closed

    # Setting a bitmap on a closed context does not change its state.
    context.set_bitmap(np.ones((4, 4, 4), np.uint8))
    assert context._bitmap_and_format is None
    # And presenting returns 'skip'.
    assert context._rc_present()["method"] == "skip"

    canvas.close()


# %% With a real wgpu downloader.


@pytest.mark.skipif(not can_use_wgpu_lib, reason="Needs wgpu lib")
def test_close_cancels_inflight_wgpu_download():
    import wgpu

    device = wgpu.utils.get_default_device()

    canvas = OffscreenRenderCanvas()
    context = canvas.get_context("wgpu")
    context.configure(device=device, format=None)

    def draw_frame():
        texture = context.get_current_texture()
        encoder = device.create_command_encoder()
        render_pass = encoder.begin_render_pass(
            color_attachments=[
                {
                    "view": texture.create_view(),
                    "resolve_target": None,
                    "clear_value": (0, 1, 0, 1),
                    "load_op": wgpu.LoadOp.clear,
                    "store_op": wgpu.StoreOp.store,
                }
            ],
        )
        render_pass.end()
        device.queue.submit([encoder.finish()])

    canvas.request_draw(draw_frame)

    # Initiate an (async) present. The texture is downloaded in the background.
    canvas._draw_and_present(force_sync=False)
    downloader = context._downloader
    assert downloader is not None
    action = downloader._action
    assert action is not None
    buffer = downloader._buffer
    assert buffer is not None

    # Close while the download is still in flight. This must cancel the action
    # and release (unmap) the download buffer.
    canvas.close()
    assert downloader._closed
    assert action._cancelled
    assert buffer.map_state != "pending"
    assert buffer.map_state != "mapped"
    assert context.is_closed

    # A late resolve is a no-op, and does not call back into the closed canvas.
    assert action.resolve() is None
    assert canvas._last_image is None

    # Closing again is harmless.
    canvas.close()


# %% With the scheduler running.


class _SchedulerLoop(StubLoop):
    pass


class _SchedulerGroup(BaseCanvasGroup):
    pass


class _ScheduledCanvas(AsyncCanvas):
    _rc_canvas_group = _SchedulerGroup(_SchedulerLoop())

    def __init__(self):
        super().__init__(update_mode="ondemand", max_fps=100)
        self._present_to_screen = False

    def _rc_request_paint(self):
        pass


def _run_loop_for(loop, delay):
    end_time = time.perf_counter() + delay
    while time.perf_counter() < end_time:
        time.sleep(0.001)
        loop.run()


def test_close_while_scheduler_present_in_flight():
    canvas = _ScheduledCanvas()
    context = FakeAsyncContext({"method": "bitmap", "formats": ["rgba-u8"]})
    context._rc_set_size_dict(canvas._size_info)
    canvas._canvas_context = context

    loop = canvas._rc_canvas_group.get_loop()

    canvas.request_draw(lambda: None)

    # Let the scheduler tick, so the draw starts and the async present stays
    # in flight (the fake awaitable only completes when we resolve it).
    _run_loop_for(loop, 0.15)
    assert context.present_count == 1
    assert canvas.presented == []

    # Close while the scheduler is waiting for the present to complete. The
    # scheduler's wait must be released, even though the present is discarded.
    scheduler = canvas._BaseRenderCanvas__scheduler
    assert scheduler._ready_for_present is not None
    canvas.close()
    assert canvas.get_closed()
    assert scheduler._ready_for_present is None

    # Resolving the in-flight download must not touch the closed canvas.
    context.awaitables[0].resolve()
    assert canvas.presented == []

    # The loop keeps ticking without errors.
    _run_loop_for(loop, 0.05)


if __name__ == "__main__":
    run_tests(globals())
