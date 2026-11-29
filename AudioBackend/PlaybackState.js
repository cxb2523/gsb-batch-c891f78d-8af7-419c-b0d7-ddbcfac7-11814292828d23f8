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
import { readdirSync } from 'node:fs';
import i18next from '../Utilities/i18n.js';

const t = i18next.t;

// The queue exactly as it exists on disk. It is never mutated so the playlist
// can always be rebuilt from its original order.
export const originalQueue = readdirSync('music');

// The live play order. Only setQueue() may replace it.
export let queue = originalQueue.slice();

// The single source of truth for "what is playing right now". Every navigation
// path (manual selection, next, previous, reshuffle, natural end, votes and
// forced skips) reads and updates these values.
export let currentIndex = -1;
export let currentFile = null;
export let trackId = 0;

// Player state. 0 = playing, 1 = paused, 2 = stopped (same meaning as before).
export let playerStatus = 2;
export let isAudioStatePaused = true;

// Snapshot of the track that was actually handed to the player last time.
export let trackInfo = null;

// The audio resource that is currently expected to be playing. Player events
// are only honoured when they refer to this exact resource, which lets us tell
// a natural end apart from the Idle event produced by an intentional stop.
let activeResource = null;

// Votes are scoped to a direction ("next"/"previous") and a track id, so a
// tally can never leak across a direction change or a track change.
export const votes = new Set();
export let voteDirection = null;
export let voteTrackId = null;

function statusText(status) {
  if (status === 0) return t('playPlayerState');
  if (status === 1) return t('pausePlayerState');
  return t('stopPlayerState');
}

export function getQueue() {
  return queue;
}

export function getQueueLength() {
  return queue.length;
}

export function getCurrentIndex() {
  return currentIndex;
}

export function getCurrentFile() {
  return currentFile;
}

export function getTrackId() {
  return trackId;
}

export function getTrackInfo() {
  return trackInfo;
}

export function getPlayerStateText() {
  return statusText(playerStatus);
}

export function getActiveResource() {
  return activeResource;
}

export function setActiveResource(resource) {
  activeResource = resource || null;
}

export function setQueue(next) {
  queue = Array.isArray(next) ? next.slice() : [];
}

export function setTrackInfo(info) {
  trackInfo = info;
}

// Points the "current track" cursor at a queue position without starting
// playback. playAudio() later confirms it once the resource is created.
export function selectIndex(index) {
  currentIndex = index;
  currentFile = queue[index] ?? null;
}

export function setPlayerStatus(status) {
  playerStatus = status;
  isAudioStatePaused = status === 1 || status === 2;
}

// Called immediately before a new resource is played. Bumping trackId
// invalidates every vote that was cast for the previous track.
export function beginPlayback(file, index) {
  currentFile = file;
  currentIndex = index;
  trackId += 1;
  playerStatus = 0;
  isAudioStatePaused = false;
  resetVotes();
  return trackId;
}

// Natural end / failure of the active track. Clears playback bookkeeping but
// keeps the current index and file, so getCurrentIndex() is still valid while
// the next track is being resolved (and correctly signals "last track").
export function finishPlayback() {
  activeResource = null;
}

export function clearCurrentTrack() {
  currentIndex = -1;
  currentFile = null;
  trackInfo = null;
  activeResource = null;
}

export function resetVotes() {
  votes.clear();
  voteDirection = null;
  voteTrackId = null;
}

// Returns the vote set for the given direction, discarding the previous tally
// whenever the direction or the current track changed.
export function syncVoteContext(direction) {
  if (voteDirection !== direction || voteTrackId !== trackId) {
    votes.clear();
    voteDirection = direction;
    voteTrackId = trackId;
  }
  return votes;
}

// Read-only view of the tally for a direction. Unlike syncVoteContext this never
// mutates the vote state, so informational commands (/status) cannot reset a
// running vote.
export function peekVotes(direction) {
  if (voteDirection !== direction || voteTrackId !== trackId) return new Set();
  return votes;
}

export function getVoteDirection() {
  return voteDirection;
}
