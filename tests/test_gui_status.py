"""Tests for the GUI progress/status update that drives the retry button."""
import pytest

from onthespot import runtimedata
from onthespot.gui import mainui


class _Widget:
    def __init__(self):
        self.visible = False

    def show(self):
        self.visible = True

    def hide(self):
        self.visible = False


class _Label:
    def __init__(self):
        self.text = ''

    def setText(self, value):
        self.text = value


class _Bar:
    def __init__(self):
        self.value = 0

    def setValue(self, value):
        self.value = value


@pytest.fixture(autouse=True)
def clean_state():
    runtimedata.downloads_status.clear()
    runtimedata.downloaded_data.clear()
    runtimedata.failed_downloads.clear()
    runtimedata.cancel_list.clear()
    runtimedata.cancelled.clear()
    yield
    runtimedata.downloads_status.clear()
    runtimedata.downloaded_data.clear()
    runtimedata.failed_downloads.clear()
    runtimedata.cancel_list.clear()
    runtimedata.cancelled.clear()


def _register(media_id):
    runtimedata.downloads_status[media_id] = {
        'status_label': _Label(),
        'progress_bar': _Bar(),
        'btn': {
            'cancel': _Widget(),
            'retry': _Widget(),
            'locate': _Widget(),
        },
    }


def test_cancelled_hides_retry_button():
    _register('t1')
    mainui.dl_progress_update(['t1', 'Cancelled', [0, 100]])

    status = runtimedata.downloads_status['t1']
    assert status['status_label'].text == 'Cancelled'
    assert status['btn']['retry'].visible is False
    assert status['btn']['cancel'].visible is False


def test_unavailable_hides_retry_button():
    _register('t1')
    mainui.dl_progress_update(['t1', 'Unavailable', [0, 100]])

    status = runtimedata.downloads_status['t1']
    assert status['btn']['retry'].visible is False


def test_failed_shows_retry_button():
    _register('t1')
    mainui.dl_progress_update(['t1', 'Failed', None])

    status = runtimedata.downloads_status['t1']
    assert status['status_label'].text == 'Failed'
    assert status['btn']['retry'].visible is True


def test_completed_records_downloaded_data():
    _register('t1')
    mainui.dl_progress_update(['t1', 'Downloaded', [100, 100], 'C:/music/t1.ogg', 'One'])

    assert runtimedata.downloaded_data['t1']['media_path'] == 'C:/music/t1.ogg'
    assert runtimedata.downloaded_data['t1']['media_name'] == 'One'


def test_retry_all_skips_cancelled_items(monkeypatch):
    _register('t1')
    _register('t2')
    runtimedata.failed_downloads['t1'] = {'media_id': 't1'}
    runtimedata.failed_downloads['t2'] = {'media_id': 't2'}
    runtimedata.cancelled.add('t1')

    queued = []
    monkeypatch.setattr(mainui.download_queue, 'put', lambda item: queued.append(item))

    mainui.retry_all_failed_downloads()

    assert [item['media_id'] for item in queued] == ['t2']
    assert 't1' not in runtimedata.failed_downloads
    assert runtimedata.downloads_status['t2']['status_label'].text == 'Waiting'
    # The cancelled item keeps its previous status and is not re-queued.
    assert runtimedata.downloads_status['t1']['status_label'].text == ''

