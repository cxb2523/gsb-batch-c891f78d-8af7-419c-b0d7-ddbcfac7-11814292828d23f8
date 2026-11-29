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
import { readFileSync } from 'node:fs';
import { joinVoiceChannel, VoiceConnectionStatus, AudioPlayerStatus } from '@discordjs/voice';
import { player } from './Player.js';
import { handleResourceIdle, handleResourceError } from './AudioControl.js';
import { shufflePlaylist, orderPlaylist } from './QueueSystem.js';
import i18next from '../Utilities/i18n.js';

const { voiceChannel, shuffle } = JSON.parse(readFileSync('./config.json', 'utf-8'));
const t = i18next.t;

let listenersAttached = false;

export function attachPlayerListeners(bot) {
  if (listenersAttached) return;
  listenersAttached = true;

  // handleResourceIdle/handleResourceError only act on the resource that is
  // currently active and forget it as they advance, so a single finished or
  // failed track advances the queue exactly once even when the player emits
  // both an error and an Idle event.
  player.on('error', error => {
    console.error(error);
    handleResourceError(bot, error);
  });

  player.on(AudioPlayerStatus.Idle, oldState => {
    console.log(t('musicsFinished'));
    handleResourceIdle(bot, oldState);
  });
}

export async function voiceInit(bot) {
  attachPlayerListeners(bot);

  bot.channels.fetch(voiceChannel).then(async channel => {
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator
    });

    connection.on(VoiceConnectionStatus.Connecting, () => {
      console.log(t('voiceConnecting', { channel: channel.name }));
    });

    connection.on(VoiceConnectionStatus.Ready, async() => {
      console.log(t('voiceReady'));
      return (shuffle) ? await shufflePlaylist(bot) : await orderPlaylist(bot);
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      console.log(t('voiceDestroyed'));
    });

    return connection.subscribe(player);
  }).catch(e => { console.error(e); });
}
