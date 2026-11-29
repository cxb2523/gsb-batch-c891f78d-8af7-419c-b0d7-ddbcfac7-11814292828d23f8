# Copyright (C) 2026 by Kanha-Team@Github, < https://github.com/Kanha-Team>.
#
# This file is part of < https://github.com/Kanha-Team/MeowMusic > project,
# and is released under the "GNU v3.0 License Agreement".
# Please see < https://github.com/Kanha-Team/MeowMusic/blob/main/LICENSE >
#
# All rights reserved


import os
from random import randint

from pyrogram.types import InlineKeyboardMarkup

import config
from MeowMusic import Carbon, YouTube, app
from MeowMusic.core.call import Meow
from MeowMusic.misc import db
from MeowMusic.utils.database import add_active_video_chat, is_active_chat
from MeowMusic.utils.exceptions import AssistantErr
from MeowMusic.utils.inline import aq_markup, close_markup, stream_markup
from MeowMusic.utils.pastebin import MeowBin
from MeowMusic.utils.stream.autoclear import clean_queue_files
from MeowMusic.utils.stream.queue import (
    put_queue,
    put_queue_index,
    remove_queue_entry,
)
from MeowMusic.utils.thumbnails import get_thumb


async def _reset_idle_queue(chat_id):
    """Drop a stale queue (chat no longer active) releasing every reference."""
    await clean_queue_files(db.get(chat_id))
    db[chat_id] = []


async def _enqueue_and_join(
    chat_id,
    original_chat_id,
    queue_file,
    join_file,
    title,
    duration_min,
    user_name,
    vidid,
    user_id,
    streamtype,
    video,
    forceplay,
    thumbnail=None,
    index: bool = False,
):
    """Enqueue an immediate-playback entry then join the voice chat.

    The queue entry (and its file reference) is created *before*
    ``join_call`` so that a failed join can be rolled back deterministically.
    On failure the freshly created entry is removed and its reference
    released; the on-disk file is deleted only when no other queue entry
    still references it (e.g. the same song playing in another group).
    """
    if index:
        entry = await put_queue_index(
            chat_id,
            original_chat_id,
            queue_file,
            title,
            duration_min,
            user_name,
            vidid,
            streamtype,
            forceplay=forceplay,
        )
    else:
        entry = await put_queue(
            chat_id,
            original_chat_id,
            queue_file,
            title,
            duration_min,
            user_name,
            vidid,
            user_id,
            streamtype,
            forceplay=forceplay,
        )
    try:
        await Meow.join_call(
            chat_id,
            original_chat_id,
            join_file,
            video=video,
            image=thumbnail,
        )
    except Exception:
        await remove_queue_entry(chat_id, entry)
        raise
    return entry


async def stream(
    _,
    mystic,
    user_id,
    result,
    chat_id,
    user_name,
    original_chat_id,
    video: bool | str | None = None,
    streamtype: bool | str | None = None,
    spotify: bool | str | None = None,
    forceplay: bool | str | None = None,
):
    if not result:
        return
    if forceplay:
        # Settle the replaced entry's file reference before anything new is
        # registered; remaining queued songs stay untouched behind the insert.
        await Meow.force_stop_stream(chat_id)
    if streamtype == "playlist":
        msg = f"{_['play_19']}\n\n"
        count = 0
        for search in result:
            if int(count) == config.PLAYLIST_FETCH_LIMIT:
                continue
            try:
                (
                    title,
                    duration_min,
                    duration_sec,
                    thumbnail,
                    vidid,
                ) = await YouTube.details(search, not spotify)
            except:
                continue
            if str(duration_min) == "None":
                continue
            if duration_sec > config.DURATION_LIMIT:
                continue
            if await is_active_chat(chat_id):
                await put_queue(
                    chat_id,
                    original_chat_id,
                    f"vid_{vidid}",
                    title,
                    duration_min,
                    user_name,
                    vidid,
                    user_id,
                    "video" if video else "audio",
                )
                position = len(db.get(chat_id)) - 1
                count += 1
                msg += f"{count}. {title[:70]}\n"
                msg += f"{_['play_20']} {position}\n\n"
            else:
                if not forceplay:
                    await _reset_idle_queue(chat_id)
                status = True if video else None
                try:
                    file_path, direct = await YouTube.download(
                        vidid, mystic, video=status, videoid=True
                    )
                except:
                    raise AssistantErr(_["play_14"])
                queue_file = file_path if direct else f"vid_{vidid}"
                try:
                    await _enqueue_and_join(
                        chat_id,
                        original_chat_id,
                        queue_file,
                        file_path,
                        title,
                        duration_min,
                        user_name,
                        vidid,
                        user_id,
                        "video" if video else "audio",
                        status,
                        forceplay,
                        thumbnail=thumbnail,
                    )
                except AssistantErr:
                    raise
                except Exception:
                    raise AssistantErr(_["play_14"])
                img = await get_thumb(vidid)
                button = stream_markup(_, chat_id)
                run = await app.send_photo(
                    original_chat_id,
                    photo=img,
                    caption=_["stream_1"].format(
                        f"https://www.youtube.com/watch?v={vidid}",
                        title[:23],
                        duration_min,
                        user_name,
                    ),
                    reply_markup=InlineKeyboardMarkup(button),
                )
                db[chat_id][0]["mystic"] = run
                db[chat_id][0]["markup"] = "stream"
        if count == 0:
            return
        else:
            link = await MeowBin(msg)
            lines = msg.count("\n")
            if lines >= 17:
                car = os.linesep.join(msg.split(os.linesep)[:17])
            else:
                car = msg
            carbon = await Carbon.generate(car, randint(100, 10000000))
            upl = close_markup(_)
            return await app.send_photo(
                original_chat_id,
                photo=carbon,
                caption=_["play_21"].format(position, link),
                reply_markup=upl,
            )
    elif streamtype == "youtube":
        link = result["link"]
        vidid = result["vidid"]
        title = (result["title"]).title()
        duration_min = result["duration_min"]
        thumbnail = result["thumb"]
        status = True if video else None
        try:
            file_path, direct = await YouTube.download(
                vidid, mystic, videoid=True, video=status
            )
        except:
            raise AssistantErr(_["play_14"])
        if await is_active_chat(chat_id):
            await put_queue(
                chat_id,
                original_chat_id,
                file_path if direct else f"vid_{vidid}",
                title,
                duration_min,
                user_name,
                vidid,
                user_id,
                "video" if video else "audio",
            )
            position = len(db.get(chat_id)) - 1
            button = aq_markup(_, chat_id)
            await app.send_message(
                chat_id=original_chat_id,
                text=_["queue_4"].format(position, title[:27], duration_min, user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
        else:
            if not forceplay:
                await _reset_idle_queue(chat_id)
            queue_file = file_path if direct else f"vid_{vidid}"
            try:
                await _enqueue_and_join(
                    chat_id,
                    original_chat_id,
                    queue_file,
                    file_path,
                    title,
                    duration_min,
                    user_name,
                    vidid,
                    user_id,
                    "video" if video else "audio",
                    status,
                    forceplay,
                    thumbnail=thumbnail,
                )
            except AssistantErr:
                raise
            except Exception:
                raise AssistantErr(_["play_14"])
            img = await get_thumb(vidid)
            button = stream_markup(_, chat_id)
            run = await app.send_photo(
                original_chat_id,
                photo=img,
                caption=_["stream_1"].format(
                    f"https://www.youtube.com/watch?v={vidid}",
                    title[:23],
                    duration_min,
                    user_name,
                ),
                reply_markup=InlineKeyboardMarkup(button),
            )
            db[chat_id][0]["mystic"] = run
            db[chat_id][0]["markup"] = "stream"
    elif streamtype == "soundcloud":
        file_path = result["filepath"]
        title = result["title"]
        duration_min = result["duration_min"]
        if await is_active_chat(chat_id):
            await put_queue(
                chat_id,
                original_chat_id,
                file_path,
                title,
                duration_min,
                user_name,
                streamtype,
                user_id,
                "audio",
            )
            position = len(db.get(chat_id)) - 1
            button = aq_markup(_, chat_id)
            await app.send_message(
                chat_id=original_chat_id,
                text=_["queue_4"].format(position, title[:27], duration_min, user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
        else:
            if not forceplay:
                await _reset_idle_queue(chat_id)
            try:
                await _enqueue_and_join(
                    chat_id,
                    original_chat_id,
                    file_path,
                    file_path,
                    title,
                    duration_min,
                    user_name,
                    streamtype,
                    user_id,
                    "audio",
                    None,
                    forceplay,
                )
            except AssistantErr:
                raise
            except Exception:
                raise AssistantErr(_["play_14"])
            button = stream_markup(_, chat_id)
            run = await app.send_photo(
                original_chat_id,
                photo=config.SOUNCLOUD_IMG_URL,
                caption=_["stream_1"].format(
                    config.SUPPORT_CHAT, title[:23], duration_min, user_name
                ),
                reply_markup=InlineKeyboardMarkup(button),
            )
            db[chat_id][0]["mystic"] = run
            db[chat_id][0]["markup"] = "tg"
    elif streamtype == "telegram":
        file_path = result["path"]
        link = result["link"]
        title = (result["title"]).title()
        duration_min = result["dur"]
        status = True if video else None
        if await is_active_chat(chat_id):
            await put_queue(
                chat_id,
                original_chat_id,
                file_path,
                title,
                duration_min,
                user_name,
                streamtype,
                user_id,
                "video" if video else "audio",
            )
            position = len(db.get(chat_id)) - 1
            button = aq_markup(_, chat_id)
            await app.send_message(
                chat_id=original_chat_id,
                text=_["queue_4"].format(position, title[:27], duration_min, user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
        else:
            if not forceplay:
                await _reset_idle_queue(chat_id)
            try:
                await _enqueue_and_join(
                    chat_id,
                    original_chat_id,
                    file_path,
                    file_path,
                    title,
                    duration_min,
                    user_name,
                    streamtype,
                    user_id,
                    "video" if video else "audio",
                    status,
                    forceplay,
                )
            except AssistantErr:
                raise
            except Exception:
                raise AssistantErr(_["play_14"])
            if video:
                await add_active_video_chat(chat_id)
            button = stream_markup(_, chat_id)
            run = await app.send_photo(
                original_chat_id,
                photo=config.TELEGRAM_VIDEO_URL if video else config.TELEGRAM_AUDIO_URL,
                caption=_["stream_1"].format(link, title[:23], duration_min, user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
            db[chat_id][0]["mystic"] = run
            db[chat_id][0]["markup"] = "tg"
    elif streamtype == "live":
        link = result["link"]
        vidid = result["vidid"]
        title = (result["title"]).title()
        thumbnail = result["thumb"]
        duration_min = "Live Track"
        status = True if video else None
        if await is_active_chat(chat_id):
            await put_queue(
                chat_id,
                original_chat_id,
                f"live_{vidid}",
                title,
                duration_min,
                user_name,
                vidid,
                user_id,
                "video" if video else "audio",
            )
            position = len(db.get(chat_id)) - 1
            button = aq_markup(_, chat_id)
            await app.send_message(
                chat_id=original_chat_id,
                text=_["queue_4"].format(position, title[:27], duration_min, user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
        else:
            if not forceplay:
                await _reset_idle_queue(chat_id)
            n, file_path = await YouTube.video(link)
            if n == 0:
                raise AssistantErr(_["str_3"])
            try:
                await _enqueue_and_join(
                    chat_id,
                    original_chat_id,
                    f"live_{vidid}",
                    file_path,
                    title,
                    duration_min,
                    user_name,
                    vidid,
                    user_id,
                    "video" if video else "audio",
                    status,
                    forceplay,
                    thumbnail=thumbnail if thumbnail else None,
                )
            except AssistantErr:
                raise
            except Exception:
                raise AssistantErr(_["play_14"])
            img = await get_thumb(vidid)
            button = stream_markup(_, chat_id)
            run = await app.send_photo(
                original_chat_id,
                photo=img,
                caption=_["stream_1"].format(
                    f"https://www.youtube.com/watch?v={vidid}",
                    title[:23],
                    duration_min,
                    user_name,
                ),
                reply_markup=InlineKeyboardMarkup(button),
            )
            db[chat_id][0]["mystic"] = run
            db[chat_id][0]["markup"] = "tg"
    elif streamtype == "index":
        link = result
        title = "ɪɴᴅᴇx ᴏʀ ᴍ3ᴜ8 ʟɪɴᴋ"
        duration_min = "00:00"
        if await is_active_chat(chat_id):
            await put_queue_index(
                chat_id,
                original_chat_id,
                "index_url",
                title,
                duration_min,
                user_name,
                link,
                "video" if video else "audio",
            )
            position = len(db.get(chat_id)) - 1
            button = aq_markup(_, chat_id)
            await mystic.edit_text(
                text=_["queue_4"].format(position, title[:27], duration_min, user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
        else:
            if not forceplay:
                await _reset_idle_queue(chat_id)
            try:
                await _enqueue_and_join(
                    chat_id,
                    original_chat_id,
                    "index_url",
                    link,
                    title,
                    duration_min,
                    user_name,
                    link,
                    user_id,
                    "video" if video else "audio",
                    True if video else None,
                    forceplay,
                    index=True,
                )
            except AssistantErr:
                raise
            except Exception:
                raise AssistantErr(_["play_14"])
            button = stream_markup(_, chat_id)
            run = await app.send_photo(
                original_chat_id,
                photo=config.STREAM_IMG_URL,
                caption=_["stream_2"].format(user_name),
                reply_markup=InlineKeyboardMarkup(button),
            )
            db[chat_id][0]["mystic"] = run
            db[chat_id][0]["markup"] = "tg"
            await mystic.delete()
