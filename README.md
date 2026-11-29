# 🐇 bhop ascent

A browser bunny-hop (bhop) movement game. Open `index.html` in any modern
browser and play — no build step, no server, no dependencies, no downloads.

You climb a six-stage spiral of floating pads, one air-strafe at a time. The
movement model is the whole game: a 30 u/s air-wish cap, tactile ground
friction, and a rigid 128Hz simulation that behaves identically on a 60Hz and a
240Hz display.

## Play

1. Open `index.html`.
2. Click to lock the pointer.
3. Hold `W` to run, `Space` / mouse wheel / left click to hop, and `A`/`D` while
   sweeping the mouse to gain speed in the air.

### Controls

| input | action |
|-|-|
| `W A S D` | move |
| Mouse | look (pointer lock) |
| `Space` / wheel / `LMB` | jump |
| `Ctrl` or `C` | duck |
| `R` | restart run |
| `Q` | back to last checkpoint |
| `F1` | toggle auto-hop |
| `M` | mute / unmute |
| `Esc` | pause (release pointer) |

## How the movement works

Air acceleration is the classic `air accelerate` clamp:

```
wishspd    = min(wishspeed, 30)          // the whole skill ceiling
currentspd = vel.x*wx + vel.z*wz
addspeed   = wishspd - currentspd
if (addspeed <= 0) return                // already faster than 30 that way
accelspeed = airAccelerate * wishspeed * dt
if (accelspeed > addspeed) accelspeed = addspeed
vel += accelspeed * wish                      // wish
```

The rate you accelerate toward the wish direction is not capped — only the
wish speed is. So once you are moving faster than 30 u/s forward, holding `W`
adds nothing; the only way to gain is to point the wish nearly sideways to your
velocity and keep rotating it with the mouse, tick after tick, alternating your
strafe each hop. The per-tick ceiling is `sqrt(v² + 30²) − v`, so gains shrink
as you speed up and a run is a grind, not a switch.

Tick order, every tick:

```
half gravity → jump → friction → accelerate → move → categorise → half gravity
```

Jumping happens before friction, so a frame-perfect hop preserves every unit of
speed; touching down without jumping costs ~4%.

### Fixed 128Hz simulation

The simulation runs at a hard 128 ticks per second. Real frame time is fed into
an accumulator and drained in fixed 1/128s ticks. Each frame's mouse delta is
split across the tick intervals it overlaps (evenly, when a frame spans whole
ticks), so the per-tick mouse movement depends only on how fast you move the
mouse — never on your frame rate. Rendering interpolates between the last two
tick snapshots, so motion stays smooth at any refresh rate.

### Auto-hop

On by default and purely timing: it re-jumps the tick after you land, and never
touches your direction or velocity. Standing still on a pad does not trigger it,
so you can always walk back and run up. Toggle with `F1`.

## The course

`bhop_ascent` is a six-stage spiral that climbs ~1500 units above its start,
with 49 pads. Every pad is strictly higher than the last; falls do not end the
run — you return to the last checkpoint and your clock keeps running.

| stage | what it asks for |
|-|-|
| **IGNITION** | find the rhythm |
| **ASCENT** | every pad higher than the last |
| **ZIGZAG** | pads thrown side to side — flip the strafe every hop |
| **THE VOID** | wider gaps, longer airtime |
| **THE NEEDLE** | narrow beams — forgiving along the hop, tight across it |
| **APEX** | the last run, opening back up to the summit |

The pads are laid out so every gap clears from a straight ground-speed jump;
air-strafing is how you carry speed and shave the clock.

## Project layout

```
index.html        the game page (HUD, styles, script tags)
src/physics.js    pure movement sim — no DOM, importable in Node
src/map.js        course data + hop analysis + best-time storage helpers
src/renderer.js   tiny WebGL renderer
src/audio.js      synthesised WebAudio cues
src/game.js       DOM glue: input, pointer lock, HUD, game loop
tests/            Node test suites (no dependencies)
```

`src/physics.js` and `src/map.js` have no DOM or rendering dependencies. They
work as classic browser scripts (exposing `BhopPhysics` / `BhopMap` on the
global object) and as Node modules, so they can be tested in isolation.

## Tests

Run directly with Node (v20+), no install:

```
node tests/physics.test.mjs
node tests/map.test.mjs
```

### Movement tests (`tests/physics.test.mjs`)

Import `src/physics.js` and drive the real movement code:

- eight alternating strafe hops carry horizontal speed from 250 to over 800 u/s;
- holding only `W` never gains speed;
- feeding the same total mouse movement and key sequence at 60Hz and 240Hz
  produces identical per-tick results;
- a frame spanning four ticks splits its mouse evenly across them;
- air accelerate clamps wishspeed to 30 and skips `addspeed <= 0`;
- a frame-perfect hop pays no friction;
- tick snapshots interpolate continuously;
- auto-hop re-jumps without altering direction or speed;
- the tick is exactly 1/128s.

### Course tests (`tests/map.test.mjs`)

- six stages, every pad strictly higher than the last, climbing 1200+ units;
- no two neighbouring pads overlap into a wall;
- every hop is under the jump apex and fits the player hull;
- every gap clears at ground speed;
- a full straight-jump playthrough finishes the course;
- best times round-trip through injected storage, keyed by the course key.

## Best times

Personal bests are stored in `localStorage` under `bhop.best.bhop_ascent`, so
they survive a refresh. Clearing site data wipes them.

## License

MIT — see `LICENSE`. Take the movement model, bend it, build new maps on it.
