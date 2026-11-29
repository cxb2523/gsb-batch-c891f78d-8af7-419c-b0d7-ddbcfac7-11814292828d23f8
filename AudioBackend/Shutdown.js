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
import { EmbedBuilder } from 'discord.js';
import { audioState } from './AudioControl.js';
import { clearCurrentTrack, resetVotes } from './PlaybackState.js';
import { readFileSync, writeFile } from 'node:fs';
import { getVoiceConnection } from '@discordjs/voice';
import i18next from '../Utilities/i18n.js';

const { statusChannel, txtFile } = JSON.parse(readFileSync('./config.json', 'utf-8'));
const t = i18next.t;

export async function destroyAudio(interaction) {
  if (txtFile) {
    writeFile('now-playing.txt', t('txtNothing'), (err) => {
      if (err) { console.log(err); }
    });
  }

  // Stop the resource, settle the state and drop any pending votes so a later
  // /join starts from a clean slate.
  audioState(2);
  clearCurrentTrack();
  resetVotes();

  const connection = interaction && interaction.guild ? getVoiceConnection(interaction.guild.id) : null;
  if (connection) return connection.destroy();
  return null;
}

export async function stopBot(bot, interaction) {
  const statusEmbed = new EmbedBuilder()
    .setAuthor({ name: bot.user.username, iconURL: bot.user.avatarURL() })
    .setDescription(t('statusShutdown', { bot: bot.user.username }))
    .setColor('#0066ff');
  const channel = bot.channels.cache.get(statusChannel);
  if (!channel) return console.error(t('statusChannelError'));
  await channel.send({ embeds: [statusEmbed] });

  console.log(t('powerOff', { bot: bot.user.username }));
  await destroyAudio(interaction);
  await bot.destroy();
  return process.exit(0);
}
