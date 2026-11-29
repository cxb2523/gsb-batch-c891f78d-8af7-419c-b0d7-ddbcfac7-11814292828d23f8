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
import { player, stopPlayback } from './Player.js';
import { playIndex } from './PlayAudio.js';
import { restartQueue } from './QueueSystem.js';
import {
  getQueueLength,
  getCurrentIndex,
  getActiveResource,
  setPlayerStatus,
  clearCurrentTrack,
  finishPlayback,
  resetVotes,
  isAudioStatePaused as isPaused
} from './PlaybackState.js';
import i18next from '../Utilities/i18n.js';

const { shuffle, repeat } = JSON.parse(readFileSync('./config.json', 'utf-8'));
const t = i18next.t;

// Re-exported so the commands keep importing their status from one place.
export {
  playerStatus,
  isAudioStatePaused
} from './PlaybackState.js';

// The end of the queue. With repeat on we rebuild the queue (shuffled or in
// order) and start again; otherwise we settle into the stopped state and drop
// every outstanding vote.
async function repeatCheck(bot) {
  if (repeat) {
    console.log(t('musicRepeatingFinished'));
    return await restartQueue(bot, shuffle);
  }
  console.log(t('musicPlaylistFinished'));
  stopPlayback();
  setPlayerStatus(2);
  clearCurrentTrack();
  resetVotes();
  return null;
}

export async function nextAudio(bot) {
  const queueLength = getQueueLength();
  const index = getCurrentIndex();
  if (queueLength === 0) return null;
  if (index >= queueLength - 1) {
    return await repeatCheck(bot);
  }
  return await playIndex(bot, index + 1);
}

export async function previousAudio(bot, interaction) {
  const index = getCurrentIndex();
  if (index <= 0) {
    if (interaction) {
      return await interaction.reply({ content: t('previousBeginningPlaylist'), ephemeral: true });
    }
    return null;
  }
  if (interaction) await interaction.reply({ content: t('musicPrevious') });
  return await playIndex(bot, index - 1);
}

export function toggleAudioState() {
  if (isPaused) {
    audioState(0);
  } else {
    audioState(1);
  }
}

export function audioState(state) {
  switch (state) {
    case 0:
      if (getActiveResource()) player.unpause();
      setPlayerStatus(0);
      break;
    case 1:
      if (getActiveResource()) player.pause();
      setPlayerStatus(1);
      break;
    case 2:
      stopPlayback();
      setPlayerStatus(2);
      resetVotes();
      break;
  }
}

// --- Player event handling -------------------------------------------------
// Both handlers only advance when the event belongs to the resource we last
// handed to the player. A stale Idle/error from a resource that was already
// replaced (or intentionally stopped) is ignored, so one finished track can
// never advance the queue more than once.
export async function handleResourceIdle(bot, oldState) {
  if (!oldState || oldState.resource !== getActiveResource()) return;
  finishPlayback();
  resetVotes();
  await nextAudio(bot);
}

export async function handleResourceError(bot, error) {
  const active = getActiveResource();
  // Nothing is playing (or it was already handled): never auto-advance.
  if (!active) return;
  // An error with an identifiable resource only counts if it is the active one.
  const resource = error && error.resource;
  if (resource && resource !== active) return;
  finishPlayback();
  resetVotes();
  await nextAudio(bot);
}
