# EZ Piano — playback session acceptance tests

These pages verify that song playback, learn mode and recording playback are
**mutually exclusive sessions**: at most one runs at a time, and starting a new
session fully cancels the previous one (timers cleared, held notes silenced,
key highlights and learn indicators removed, controls returned to a consistent
idle state).

## Test pages

| Page | What it covers |
| --- | --- |
| `session-test-harness.html` | Short custom songs (same data format as `notes/*.js`): song switch mid-playback, stop mid-song, learn entry/exit, stop inside learn mode, learn song switch, recording playback stop/natural end, every cross-session transition, ESC/Space/double-click emergency stop. |
| `session-test-real-songs.html` | All 17 built-in songs transpose to playable keys; real Fur Elise / Ode to Joy / Twinkle Twinkle flows; rest-leading songs; rapid session churn; user-held notes surviving a session stop; pending learn timers cancelled on exit; recording cancelling a song; REC disabled in learn mode. |
| `session-test-idle.html` | The page loads into a consistent idle state (no session, no highlights/indicators/held notes, all buttons at their idle labels and enabled). |

Each page embeds `index.html` in an iframe and drives it through the
`window.ezPiano` debug surface, printing `PASS`/`FAIL` lines into the page and
exposing the totals on `window.__harnessDone` / `window.__idleDone`.

## Running in a browser

Serve the repository over HTTP (the song library is an ES module, so opening
the files via `file://` will not load it):

```bash
# any static file server works, e.g.
npx http-server . -p 8901
```

Then open:

- http://localhost:8901/session-test-harness.html
- http://localhost:8901/session-test-real-songs.html
- http://localhost:8901/session-test-idle.html

## Manual / console testing

The app exposes a debug surface on `window.ezPiano`, usable from the browser
console on `index.html`:

```js
// Inject a short melody using the existing { note, key, duration, gap, velocity } format
ezPiano.setCustomSong('demo', [
  { note: 'c4', key: 'f', duration: 200, gap: 10, velocity: 0.7 },
  { note: 'g4', key: 'k', duration: 200, gap: 10, velocity: 0.7 }
]);

ezPiano.playSong('demo');      // start a song session
ezPiano.playSong('fur-elise'); // switching mid-playback cancels the first song
ezPiano.enterLearnMode();      // learn mode cancels any running session
ezPiano.exitLearnMode();       // or press Stop / ESC / Space
ezPiano.setRecordedNotes([{ key: 'f', startTime: 100, endTime: 300, velocity: 0.8 }]);
ezPiano.playRecording();       // recording playback is its own session
ezPiano.stop();                // cancel whatever is active

ezPiano.getState();            // snapshot: session type, timers, highlights,
                               // indicators, held notes, button/label state
```
