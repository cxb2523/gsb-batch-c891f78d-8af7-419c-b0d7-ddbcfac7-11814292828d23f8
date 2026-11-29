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

import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { getCurrentIndex, getPlayerStateText, getQueue, getQueueLength, getTrackInfo, getVoteDirection, peekVotes } from '../AudioBackend/PlaybackState.js';
import { displayName } from '../AudioBackend/PlayAudio.js';
import { playerStatus } from '../AudioBackend/AudioControl.js';
import i18next from '../Utilities/i18n.js';

const t = i18next.t;
const DURATION_UNKNOWN = '--:--';

export default {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Checks what audio file is playing currently'),
  async execute(interaction, bot) {
    if (!interaction.member.voice.channel) return await interaction.reply({ content: t('voicePermission'), ephemeral: true });

    const trackCount = getQueueLength();
    const info = getTrackInfo();
    // Everything shown here comes from the track that was actually handed to
    // the player, never from a re-parsed or neighbouring file.
    const currentName = info ? (info.title || info.displayName) : t('notPlaying');
    const duration = info && info.duration ? info.duration : DURATION_UNKNOWN;

    const voiceChannel = interaction.member.voice.channel;
    // The command is neither a next nor a previous vote: show the tally of the
    // direction that currently owns the vote, without disturbing it.
    const votes = peekVotes(getVoteDirection() || 'next');
    const members = voiceChannel.members.filter(m => !votes.has(m.id) && !m.user.bot);
    const votesRequired = Math.ceil(members.size / 2);

    const controlEmbed = new EmbedBuilder()
      .setAuthor({ name: t('statusTitle', { bot: bot.user.username }), iconURL: bot.user.avatarURL() })
      .addFields(
        { name: t('statusState'), value: `${getPlayerStateText()}` },
        { name: t('statusTracks'), value: `${Math.max(getCurrentIndex() + 1, 0)}/${trackCount}` },
        { name: t('musicDuration'), value: `${duration}` },
        { name: t('statusVotesNeeded'), value: `${votesRequired}` }
      )
      .setColor('#0066ff');

    if (playerStatus === 0 || playerStatus === 1) {
      controlEmbed.addFields({ name: t('currentlyPlaying'), value: `${currentName}` });
      const queue = getQueue();
      const nextIndex = getCurrentIndex() + 1;
      const upNext = nextIndex >= trackCount ? t('playlistDone') : displayName(queue[nextIndex]);
      if (upNext) controlEmbed.addFields({ name: t('upNext'), value: `${upNext}` });
    }

    return interaction.reply({ embeds: [controlEmbed] });
  }
};
