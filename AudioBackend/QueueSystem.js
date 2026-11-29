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
import { playIndex } from './PlayAudio.js';
import { originalQueue, setQueue, resetVotes, getQueue } from './PlaybackState.js';
import i18next from '../Utilities/i18n.js';

const t = i18next.t;

function shuffleArray(array) {
  // Durstenfeld Shuffle
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

// Replaces the queue and plays the first track from it. Used at startup, when
// repeating and when reshuffling, so all three share one code path.
export async function startQueue(bot, { shuffle = false } = {}) {
  const next = originalQueue.slice();
  if (shuffle) shuffleArray(next);
  setQueue(next);
  resetVotes();
  return await playIndex(bot, 0);
}

export async function orderPlaylist(bot) {
  console.log(t('musicPlayOrder'));
  return await startQueue(bot, { shuffle: false });
}

export async function shufflePlaylist(bot) {
  console.log(t('musicShuffling'));
  console.log(t('musicPlayShuffle'));
  return await startQueue(bot, { shuffle: true });
}

// Restarts the queue after it reached the end while repeat is enabled.
export async function restartQueue(bot, shuffle) {
  return await startQueue(bot, { shuffle: Boolean(shuffle) });
}

// Plays a specific track by its position in the live queue. Manual selection
// goes through the same queue/index pair as every other navigation path, so a
// following "next" continues from the track that is actually playing.
export async function inputAudio(bot, index) {
  if (!Number.isInteger(index) || index < 0 || index >= getQueue().length) return null;
  resetVotes();
  return await playIndex(bot, index);
}
