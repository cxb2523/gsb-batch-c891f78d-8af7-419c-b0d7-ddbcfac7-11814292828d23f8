/**************************************************************************
 *
 *  DLAP Bot: A Discord bot that plays local audio tracks.
 *  (C) Copyright 2024
 *  Programmed by Andrew Lee
 *
 *  This program is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 ***************************************************************************/
import { parseFile } from 'music-metadata';
import { readFileSync, writeFile } from 'node:fs';
import { EmbedBuilder, AttachmentBuilder } from 'discord.js';
import { player, stopPlayback, createResource } from './Player.js';
import {
  getQueue,
  getCurrentFile,
  getCurrentIndex,
  getTrackId,
  beginPlayback,
  selectIndex,
  setTrackInfo,
  getTrackInfo,
  setActiveResource
} from './PlaybackState.js';
import i18next from '../Utilities/i18n.js';

const { statusChannel, txtFile } = JSON.parse(readFileSync('./config.json', 'utf-8'));
const t = i18next.t;

const DURATION_UNKNOWN = '--:--';

export function displayName(file) {
  if (!file) return t('notPlaying');
  return file.split('.').slice(0, -1).join('.') || file;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return DURATION_UNKNOWN;
  return new Date(seconds * 1000).toISOString().slice(11, 19);
}

// Reads everything the UI needs about one specific file. Any failure falls
// back to the file name and clears all previous metadata, so nothing from the
// previous track can leak into this one.
function emptyTrackInfo(file, index, tid) {
  return {
    file,
    index,
    trackId: tid,
    displayName: displayName(file),
    title: null,
    artist: null,
    year: null,
    album: null,
    duration: null,
    picture: null,
    hasMetadata: false
  };
}

async function readTrackInfo(file, index, tid) {
  const info = emptyTrackInfo(file, index, tid);

  try {
    const { common, format } = await parseFile('music/' + file);
    if (format && Number.isFinite(format.duration)) {
      info.duration = formatDuration(format.duration);
    }
    if (common.title) {
      info.hasMetadata = true;
      info.title = common.title;
      info.artist = common.artist || null;
      info.year = common.year || null;
      info.album = common.album || null;
      if (common.picture && common.picture.length > 0) {
        info.picture = {
          data: Buffer.from(common.picture[0].data),
          name: 'albumArt.png'
        };
      }
    }
  } catch (e) {
    console.error(e);
  }

  return info;
}

function buildNowPlayingEmbed(info) {
  const embed = new EmbedBuilder().setTitle(t('nowPlaying')).setColor('#0066ff');

  if (info.hasMetadata) {
    embed.addFields({ name: t('musicTitle'), value: info.title, inline: true });
    if (info.artist) embed.addFields({ name: t('musicArtist'), value: info.artist, inline: true });
    if (info.year) embed.addFields({ name: t('musicYear'), value: `${info.year}` });
    embed.addFields({ name: t('musicDuration'), value: info.duration || DURATION_UNKNOWN });
    if (info.picture) embed.setThumbnail('attachment://albumArt.png');
    if (info.album) {
      embed.setFooter({ text: t('playerFooter', { audioAlbum: info.album, audioFile: info.file }) });
    }
  } else {
    embed.addFields(
      { name: t('musicTitle'), value: info.displayName },
      { name: t('musicDuration'), value: info.duration || DURATION_UNKNOWN }
    );
  }

  return embed;
}

function updateNowPlayingFile(text) {
  if (!txtFile) return;
  writeFile('./now-playing.txt', text, (err) => {
    if (err) console.log(err);
  });
}

// Plays whatever is currently selected in PlaybackState. The old resource is
// always stopped before the new one is created.
export async function playAudio(bot) {
  const file = getCurrentFile();
  const index = getCurrentIndex();
  if (!file) return null;

  stopPlayback();
  const resource = createResource(file);
  const tid = beginPlayback(file, index);
  setActiveResource(resource);
  player.play(resource);
  console.log(t('nowPlayingFile', { audio: displayName(file) }));

  // Publish a file-name-based snapshot immediately so /status can never show
  // the previous track while the real metadata is still being parsed.
  setTrackInfo(emptyTrackInfo(file, index, tid));

  const info = await readTrackInfo(file, index, tid);
  // A newer track started while we were parsing; discard this stale result.
  if (getTrackId() !== tid) return info;

  setTrackInfo(info);
  updateNowPlayingFile(t('nowPlayingFile', { audio: info.displayName }));

  const channel = bot.channels.cache.get(statusChannel);
  if (!channel) {
    console.error(t('statusChannelError'));
    return info;
  }

  const statusEmbed = buildNowPlayingEmbed(info);
  if (info.picture) {
    const attachment = new AttachmentBuilder(info.picture.data, { name: info.picture.name });
    return await channel.send({ embeds: [statusEmbed], files: [attachment] });
  }
  return await channel.send({ embeds: [statusEmbed] });
}

// Selects a queue position and plays it. All navigation paths funnel through
// here so the index and the audio that is actually played can never disagree.
export async function playIndex(bot, index) {
  const queue = getQueue();
  if (!Number.isInteger(index) || index < 0 || index >= queue.length) return null;
  selectIndex(index);
  return await playAudio(bot);
}

// Exposed for the /status command so it never has to re-parse a file.
export function getNowPlayingInfo() {
  return getTrackInfo();
}
