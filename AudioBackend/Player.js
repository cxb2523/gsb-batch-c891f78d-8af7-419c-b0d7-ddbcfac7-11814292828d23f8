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
import { createAudioPlayer, createAudioResource, AudioPlayerStatus } from '@discordjs/voice';
import { getActiveResource, setActiveResource } from './PlaybackState.js';

// The real player. It is wrapped in a thin facade so it can be replaced with a
// fake during offline testing without touching the rest of the bot.
let impl = createAudioPlayer();

function defaultResourceFactory(file) {
  return createAudioResource('music/' + file);
}
let resourceFactory = defaultResourceFactory;

export const player = {
  play(resource) { return impl.play(resource); },
  stop(force) { return impl.stop(force); },
  pause() { return impl.pause(); },
  unpause() { return impl.unpause(); },
  on(event, listener) { return impl.on(event, listener); },
  get state() { return impl.state; },
  get raw() { return impl; }
};

// Swaps the underlying player (used by tests to supply a fake player).
export function setPlayerImpl(next) {
  impl = next;
}

export function setResourceFactory(fn) {
  resourceFactory = fn || defaultResourceFactory;
}

export function createResource(file) {
  return resourceFactory(file);
}

// Stops the current resource (if any) before a new one is created. The active
// resource is forgotten before stop() runs, so the Idle event this produces is
// not mistaken for a track that finished on its own.
export function stopPlayback() {
  const active = getActiveResource();
  setActiveResource(null);
  if (player.state.status !== AudioPlayerStatus.Idle) {
    player.stop(true);
  }
  return active;
}
