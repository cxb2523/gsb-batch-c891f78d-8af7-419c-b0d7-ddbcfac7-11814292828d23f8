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
import { PermissionFlagsBits } from 'discord-api-types/v10';
import { readFileSync } from 'node:fs';
import { nextAudio, previousAudio } from '../AudioBackend/AudioControl.js';
import { playerStatus, resetVotes, syncVoteContext } from '../AudioBackend/PlaybackState.js';
import i18next from '../Utilities/i18n.js';

const { djRole, ownerID } = JSON.parse(readFileSync('./config.json', 'utf-8'));
const t = i18next.t;

// Every skip is expressed as a direction plus the track it applies to. This is
// the exact same (direction, track) pair the vote tally is scoped to, so a vote
// cast for "next" can never be counted as "previous", and a tally can never
// survive into the next track.
async function skip(interaction, bot, direction) {
  // Clear the tally: either the skip happened (so votes are gone), or the
  // direction changed (so the old tally was for the wrong action).
  resetVotes();
  if (direction === 'previous') {
    return await previousAudio(bot, interaction);
  }
  await interaction.reply({ content: t('musicNext') });
  return await nextAudio(bot);
}

export async function voteSkip(interaction, bot) {
  const direction = interaction.commandName; // 'next' or 'previous'
  const subcommand = interaction.options.getSubcommand();

  if (subcommand === 'vote') {
    // Scope the tally to this direction + current track; switching either one
    // discards whatever was collected before.
    const votes = syncVoteContext(direction);

    // Get the members of the voice channel who have not voted yet
    const voiceChannel = interaction.member.voice.channel;
    const members = voiceChannel.members.filter(m => !votes.has(m.id) && !m.user.bot);
    const votesRequired = Math.ceil(members.size / 2);

    if (votes.has(interaction.user.id)) {
      return interaction.reply({ content: t('alreadyVoted', { votesRequired }), ephemeral: true });
    }

    if (playerStatus !== 0 && playerStatus !== 1) {
      return await interaction.reply({ content: t('playerStopped'), ephemeral: true });
    }

    votes.add(interaction.user.id);
    if (votes.size >= votesRequired) {
      console.log(t('enoughVotes'));
      return await skip(interaction, bot, direction);
    }
    console.log(t('votesNeeded', { votesRequired: votesRequired - 1 }));
    return await interaction.reply({ content: t('votesNeeded', { votesRequired: votesRequired - 1 }) });
  }

  if (subcommand === 'force') {
    if (!interaction.member.roles.cache.has(djRole) && interaction.user.id !== ownerID && !interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: t('rolePermission'), ephemeral: true });
    }
    console.log(t('forceSkip'));
    if (playerStatus !== 0 && playerStatus !== 1) {
      return await interaction.reply({ content: t('playerStopped'), ephemeral: true });
    }
    return await skip(interaction, bot, direction);
  }

  return null;
}
