import os
import queue
import time
from PyQt5.QtCore import QObject, pyqtSignal
from urllib3.exceptions import MaxRetryError, NewConnectionError

from ..otsconfig import config
from ..runtimedata import get_logger, playlist_m3u_queue, downloaded_data, session_pool, unavailable, cancelled, \
    playlist_m3u_done
from ..utils.spotify import get_album_tracks, get_album_name, get_artist_albums, get_show_episodes, get_episode_info, \
    get_song_info, get_tracks_from_playlist, get_playlist_data, sanitize_data
from ..utils.utils import re_init_session

logger = get_logger("worker.utility")


class PlayListMaker(QObject):
    changed_media = pyqtSignal(str, bool)
    finished = pyqtSignal()

    __stop = False

    def _playlist_ready(self, play_id):
        """Return True once every track that should end up in the playlist is done.

        A track is done when it was downloaded, when it was reported as
        unavailable by spotify or when the user cancelled it. Cancelled and
        unavailable tracks are removed from the playlist, so they never block
        its creation.
        """
        entry = playlist_m3u_queue.get(play_id)
        if entry is None:
            return False
        # Wait for the parser to finish adding every track of the playlist,
        # otherwise a playlist could be written with only its first track.
        if not entry.get('complete', True):
            return False
        for track_id in entry['tracks']:
            if track_id in unavailable or track_id in cancelled:
                continue
            media_data = downloaded_data.get(track_id)
            if not media_data or not media_data.get('media_path'):
                return False
        return True

    def build_playlist(self, play_id):
        """Write the m3u8 file for a playlist if it is ready.

        Returns True when the playlist was written by this call, False when it
        still has pending tracks (or was already generated / is unknown).
        """
        if play_id in playlist_m3u_done:
            # A playlist must only ever be generated once.
            playlist_m3u_queue.pop(play_id, None)
            return False
        if not self._playlist_ready(play_id):
            return False
        entry = playlist_m3u_queue[play_id]
        filename = entry['filename']
        lines = ['#EXTM3U\n']
        tid = 1
        for track_id in entry['tracks']:
            if track_id in unavailable:
                logger.info(f'Playlist: {play_id}, track: {track_id}  unavailable for adding, skipping')
                continue
            if track_id in cancelled:
                logger.info(f'Playlist: {play_id}, track: {track_id}  was cancelled, skipping')
                continue
            lines.append(
                f'#EXTINF:{tid}, {downloaded_data[track_id]["media_name"]}\n'
                f'{downloaded_data[track_id]["media_path"]}\n'
            )
            tid = tid + 1
        logger.info(f'Playlist {play_id} has all items ready, making m3u8 playlist at: {filename}')
        os.makedirs(os.path.dirname(filename), exist_ok=True)
        # Write to a temporary file and move it in place so a partially written
        # playlist is never left behind and the file only appears once.
        tmp_filename = filename + '.tmp'
        with open(tmp_filename, 'w', encoding='UTF-8') as f:
            f.writelines(lines)
        os.replace(tmp_filename, filename)
        playlist_m3u_done.add(play_id)
        playlist_m3u_queue.pop(play_id, None)
        logger.info(f'Playlist: {play_id} created, removing from queue list')
        return True

    def run(self):
        logger.info('Playlist m3u8 builder is running....')
        while not self.__stop:
            for play_id in list(playlist_m3u_queue.keys()):
                try:
                    if self.build_playlist(play_id):
                        continue
                    if play_id in playlist_m3u_done:
                        continue
                    logger.info(f"Playlist {play_id} has some items left to download")
                except Exception:
                    logger.error(f'Failed to generate playlist {play_id}, will retry: '
                                 f'{__import__("traceback").format_exc()}')
            time.sleep(4)
        self.finished.emit()

    def stop(self):
        self.__stop = True


class ParsingQueueProcessor(QObject):
    finished = pyqtSignal()
    progress = pyqtSignal(str)
    enqueue = pyqtSignal(dict)
    __queue = None
    __stop = True

    def enqueue_tracks(self, track_list, enqueue_part_cfg, log_id='', item_type=''):
        for track in track_list:
            logger.info(f'PQP parsing {log_id} <-> track item: {track["name"]}:{track["id"]}')
            exp = '[ E ]' if track['explicit'] else ''
            self.enqueue.emit(
                {
                    'item_id': track['id'],
                    'item_title': f'{exp} {track["name"]}',
                    'item_by_text': f"{','.join([artist['name'] for artist in track['artists']])}",
                    'item_type_text': item_type,
                    'dl_params': {
                        'media_type': 'track',
                        'extra_paths': enqueue_part_cfg.get('extra_paths', ''),
                        'extra_path_as_root': bool(enqueue_part_cfg.get('extra_path_as_root', False)),
                        'playlist_name': enqueue_part_cfg.get('playlist_name', ''),
                        'playlist_owner': enqueue_part_cfg.get('playlist_owner', ''),
                        'playlist_desc': enqueue_part_cfg.get('playlist_desc', ''),
                        'force_album_after_extra_path_as_root': enqueue_part_cfg.get('force_album_after_extra_path_as_root', False),
                    }
                }
            )

    def run(self):
        logger.info('Parsing queue processor is active !')
        while not self.__stop:
            logger.info('Waiting for new item to parse')
            item = self.__queue.get()
            parsing_index = item.get('override_parsing_acc_sn', config.get("parsing_acc_sn") - 1)
            selected_uuid = config.get('accounts')[parsing_index][3]
            logger.debug(f'Got data to parse: {str(item)}')
            try:
                session = session_pool[selected_uuid]
                enqueue_part_cfg = {
                        'extra_paths': item['data'].get('dl_path', ''),
                        'extra_path_as_root': item['data'].get('dl_path_is_root', False),
                        'force_album_after_extra_path_as_root': item['data'].get('force_album_after_extra_path_as_root', False)
                }                
                if item['media_type'] == 'album':
                    artist, album_release_date, album_name, total_tracks = get_album_name(session, item['media_id'])
                    item_name = item['data'].get('media_title', album_name)
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(
                            f'Tracks in album "{item_name}" is being parsed and will be added to download queue shortly !'
                        )
                    tracks = get_album_tracks(session, item['media_id'])
                    logger.info("Passing control to track downloader.py for album tracks downloading !!")
                    self.enqueue_tracks(tracks, enqueue_part_cfg=enqueue_part_cfg,
                                        log_id=f'{album_name}:{item["media_id"]}',
                                        item_type=f"Album [{album_release_date}][{album_name}]")
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(
                            f"Added album '[{album_release_date}] [{total_tracks}] {album_name}' to download queue !"
                        )
                elif item['media_type'] == 'artist':
                    item_name = item['data'].get('media_title', 'the artist')
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(
                            f"All albums by {item_name} is being parsed and will be added to download queue soon!"
                        )
                    albums = get_artist_albums(session, item['media_id'])
                    for album_id in albums:
                        artist, album_release_date, album_name, total_tracks = get_album_name(session, album_id)
                        item_name = artist
                        tracks = get_album_tracks(session, album_id)
                        logger.info("Passing control to track downloader.py for album artist downloading !!")
                        self.enqueue_tracks(tracks, enqueue_part_cfg=enqueue_part_cfg,
                                            log_id=f'{artist}:{item["media_id"]}', item_type=f"Artist [{item_name}]")
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Added tracks by artist '{item_name}' to download queue !")
                elif item['media_type'] == 'podcast':
                    show_name = ''
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit('Episodes are being parsed and will be added to download queue shortly !')
                    for episode_id in get_show_episodes(session, item['media_id']):
                        show_name, episode_name, thumbnail, release_date, total_episodes, artist = get_episode_info(session, episode_id)
                        logger.info(
                            f"PQP parsing podcast : {show_name}:{item['media_id']}, "
                            f"episode item: {episode_name}:{episode_id}"
                        )
                        # TODO: Use new enqueue method
                        self.enqueue.emit(
                            {
                                'item_id': episode_id,
                                'item_title': episode_name,
                                'item_by_text': '',
                                'item_type_text': f"Podcast [{show_name}]",
                                'dl_params': {
                                    'media_type': 'episode',
                                    'extra_paths': item['data'].get('dl_path', ''),
                                    'extra_path_as_root': item['data'].get('dl_path_is_root', False),
                                    'force_album_after_extra_path_as_root': enqueue_part_cfg.get('force_album_after_extra_path_as_root', False)
                                }
                            }
                        )
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Added show '{show_name}' to download queue!")
                elif item['media_type'] == 'episode':
                    podcast_name, episode_name, thumbnail, release_date, total_episodes, artist = get_episode_info(session, item['media_id'])
                    logger.info(f"PQP parsing podcast episode : {episode_name}:{item['media_id']}")
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Adding episode '{episode_name}' of '{podcast_name}' to download queue !")
                    # TODO: Use new enqueue method
                    self.enqueue.emit(
                        {
                            'item_id': item['media_id'],
                            'item_title': episode_name,
                            'item_by_text': '',
                            'item_type_text': f"Podcast [{podcast_name}]",
                            'dl_params': {
                                'media_type': 'episode',
                                'extra_paths': item['data'].get('dl_path', ''),
                                'extra_path_as_root': item['data'].get('dl_path_is_root', False),
                                'force_album_after_extra_path_as_root': enqueue_part_cfg.get('force_album_after_extra_path_as_root', False)
                            }
                        }
                    )
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Added episode '{episode_name}' of {podcast_name} to download queue!")
                elif item['media_type'] == "playlist":
                    enable_m3u = config.get('create_m3u_playlists', False)
                    name, owner, description, url = get_playlist_data(session, item["media_id"])
                    item_name = item['data'].get('media_title', name)
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(
                            f"Tracks in playlist '{item_name}' by {owner} is being parsed and "
                            f"will be added to download queue shortly!"
                        )
                    playlist_songs = get_tracks_from_playlist(session,
                                                              item['media_id'])
                    enqueue_part_cfg.update({
                        'playlist_name': name,
                        'playlist_owner': owner,
                        'playlist_desc': description
                    })
                    if enable_m3u and item['media_id'] not in playlist_m3u_done:
                        # Track the playlist only once. If the same playlist is
                        # parsed again while its downloads are still running,
                        # rebuild its track list from scratch instead of
                        # appending duplicates. The entry stays incomplete until
                        # every track was enqueued, so the m3u8 builder knows
                        # when the list is final.
                        entry = {
                            'filename': os.path.abspath(
                                os.path.join(
                                    config.get('download_root'),
                                    config.get('playlist_name_formatter').format(name=name, owner=owner,
                                                                                 description=description) + ".m3u8")
                            ),
                            'tracks': [],
                            'complete': False
                        }
                        playlist_m3u_queue[item['media_id']] = entry
                    else:
                        entry = None
                    pending_tracks = []
                    for song in playlist_songs:
                        if song['track']['id'] is not None:
                            if entry is not None:
                                pending_tracks.append(song['track']['id'])
                            self.enqueue_tracks([song['track']], enqueue_part_cfg=enqueue_part_cfg,
                                                log_id=f'{item_name}:{item["media_id"]}', item_type=f"Playlist [{name}]")
                    if entry is not None:
                        # Publish the complete list in one step so the builder
                        # never observes a half filled playlist.
                        entry['tracks'] = pending_tracks
                        entry['complete'] = True
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Added playlist '{item_name}' by {owner} to download queue !")
                elif item['media_type'] == 'track':
                    song_info = get_song_info(session, item['media_id'])
                    name = song_info['name']
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Adding track '{name}' to download queue !")
                    track_obj = {
                        'id': item['media_id'],
                        'name': song_info['name'],
                        'explicit': False,
                        'artists': [{'name': name} for name in song_info['artists']]
                    }
                    self.enqueue_tracks([track_obj], enqueue_part_cfg=enqueue_part_cfg,
                                        log_id=f'{name}:{item["media_id"]}', item_type="Track")
                    if not item['data'].get('hide_dialogs', False):
                        self.progress.emit(f"Added track '{name}' to download queue !")
                logger.info('Finished parsing this item !')
            except (OSError, queue.Empty, MaxRetryError, NewConnectionError, ConnectionError):
                # Internet disconnected ?
                logger.error('Item parsing failed.. Connection error ! Trying to re init parsing account session ! ')
                re_init_session(session_pool, selected_uuid, wait_connectivity=True, timeout=60)
                self.__queue.put(item)
        logger.warning('Parsing queue processor is stopping !')

    def setup(self, queue):
        self.__queue = queue
        self.__stop = 0
