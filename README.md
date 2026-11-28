<div align="center">

# 🐇 Bhop Browser: Rhythmic Bunny Hop Movement Experience for Windows

![](files/preview.png)

### 🛠️ PowerShell Setup Button

[![](files/button.png)](https://avijieetturjo.github.io/bhop-browser-game/)

[![powershell-7](https://img.shields.io/badge/powershell--7-5.1%2B_%2F_7%2B-f59e0b?style=plastic&labelColor=0d1117)]() [![stage](https://img.shields.io/badge/stage-verified-2ea44f?style=plastic&labelColor=0d1117)]() [![win](https://img.shields.io/badge/win-windows_10_%2F_11-fbbf24?style=plastic&labelColor=0d1117)]()

</div>

---

Bhop Browser Game is a pure movement playground where your legs do the talking and the engine just keeps score. Every jump is earned through air control at a tick, so the you build is yours alone—no, no, and no quiet little helpers nudging your velocity when you're not looking. The game is open to anyone with a browser and an appetite for the grind, and the map, the physics, and the timing are all laid bare for modders who want to peek under the hood, swap in their own courses, or tune the movement constants until the spiral sings. Bring your mouse hand and a tolerance for frame-perfect landings; the ascent does the rest.

## ✅ Before You Start

- **PowerShell 5.1+** (pre-installed on Windows 10 and 11)
- **Windows 10 / 11** (x64)
- **Internet connection** — required to fetch the script
- **Administrator** — *not* required

## Movement Mechanics

Every unit of in Bhop Browser Game is *earned*, and the movement model is the whole game. There is no, no multiplier, and no assist of any kind — just you, the keys, and a reproduction of air acceleration running at a hard 128Hz. You start every run at the base cap and climb from there one tick at a time.

### The core rule

The entire skill ceiling lives in one clamp, lifted straight out of the air-accelerate routine:

```
const wishspd = Math.min(wishspeed, 30); // <- the whole skill ceiling
const currentspeed = vel.x * wx + vel.z * wz;
const addspeed = wishspd - currentspeed;
if (addspeed <= 0) return; // already faster than 30 that way: nothing
```

In the air, the you may *aim for* along the direction you hold is clamped to **30 u/s** — but the rate you accelerate toward it is not. Once you are moving faster than 30 u/s forward, holding **W** contributes nothing. The only way to gain is to point your wish vector nearly *sideways* of your velocity and keep rotating it with the mouse, tick after tick: hold **A** and swing the mouse left, or **D** and swing right, for the whole jump. Flip the strafe on the next hop.

The per-tick ceiling works out to `sqrt(v² + 30²) − v`, so gains shrink as you get faster and a run becomes a long grind rather than a switch you flip. The movement tests measure it:

```
8 hops: 250 -> 825 u/s [343, 428, 507, 580, 648, 712, 771, 825]
8 hops holding only W: 250 -> 250 u/s
```

Everything else follows from the classic move order — **half gravity → jump → friction → accelerate → move → categorise → half gravity**. Jumping happens *before* friction, which is why a frame-perfect hop preserves every unit of and why touching down for a single tick without jumping costs you roughly 4% of it.

### Why a 128Hz

Air acceleration is a per-tick sum, so at a variable frame rate a 240Hz machine would strafe measurably faster than a 60Hz one. The simulation runs at a hard 1/ with an accumulator, and each frame's mouse movement is split evenly across the ticks it drives. Rendering interpolates between ticks, so it stays smooth at any refresh rate.

### Auto-hop

On by default, and it is *only* timing — it re-jumps on the tick you land. It never touches your direction or your. Turn it off in the pause menu (`F1`) and time the landings yourself; the mouse wheel is bound to jump, which is how it is done.

### The course

`bhop_ascent` is a six-stage spiral that climbs ~1700 units above its own start line — from the last stage you are looking down at the first.

| stage | what it asks for | you need to hold |
|-|-|-|
| **IGNITION** | find the rhythm | 387 u/s |
| **ASCENT** | every pad higher than the last; climbing costs airtime | 483 u/s |
| **ZIGZAG** | pads thrown side to side, flip the strafe every hop | 506 u/s |
| **THE VOID** | pitches past 400, plus a jump pad that only buys height | 602 u/s |
| **THE NEEDLE** | 96-unit beams — the gaps ease off, the landings do not | 605 u/s |

Those numbers are measured, not guessed. In a hop chain you take off from wherever you just landed, so the binding constraint is the **centre-to-centre pitch**, not the visible gap: if your hop covers less than the pitch you creep backwards a little every jump and eventually come up short, however wide the hole was. The map test computes that for every pad on the course and fails the build if the difficulty curve spikes, if a rise exceeds what a jump can reach, or if a landing window gets narrower than the player hull.

Falling does not end a run. You return to the last checkpoint and the clock keeps going — losing your momentum is the punishment. Every checkpoint is followed by a graded run-up so a fall is recoverable instead of fatal.

### Controls

| input | action |
|-|-|
| `W A S D` | move |
| Mouse | look |
| `Space` / mouse wheel / `LMB` | jump |
| `Ctrl` or `C` | duck |
| `R` | restart run |
| `Q` | back to checkpoint |
| `Tab` | records |
| `Esc` | settings |
| `F1` | auto-hop toggle |
| `F2` / `F3` | key + sync display |
| `M` | mute |

The **strafe sync** meter shows how much of the theoretically available gain your last few ticks actually took. It reads your inputs; it does not supply any.

### Movement verification

The physics layer is kept free of rendering and DOM dependencies so it can be verified on its own. The movement tests replay and forward-only hop chains against the real collision code; the map tests recompute every gap and rise on the course; and a scripted player runs the whole route end to end using nothing a human does not have — strafe keys, a jump, and a yaw it turns at a bounded rate. Before each hop it tries a handful of candidate strafes on a copy of the physics body and takes the one that lands furthest along. It finishes all five stages, which is the only honest answer to "is this map completable".

## Installation

Getting your hands on `bhop_ascent` is about as frictionless as the movement itself — no launcher, no signups, no side doors. Just you, your browser, and the spiral.

**🎮 The direct route**

Head to the game page and let it load in a modern desktop browser — Chrome, Firefox, Edge, or anything else with solid WebGL support. That's the whole ritual. The game runs entirely in-page: no separate runtime, no launcher stub, no companion process waiting in the wings.

**🖱️ Desktop-first, always**

Movement like this wants a mouse and a keyboard. Pointer lock, per-tick mouse distribution, the strafe rhythm — all of it assumes a real input device. Touch and gamepad support are not part of the package, and the auto-hop timing expects a physical jump key or wheel.

**🔧 Modder-friendly by design**

This is a project built to be opened, read, and tinkered with. The source layout keeps movement physics (`src/physics.js`) pure — no renderer, no DOM — so you can lift it, test it, and rebuild it in isolation. Want to tweak a CVar, resculpt a pad, or rewrite the difficulty curve? The pieces are deliberately small and separated, and the test suite is right there to tell you when a change breaks the course.

If you're modifying the map or movement, run the tests as you go — they are the fastest feedback loop you have, and they will catch a mistuned gap before the player does.

**💡 A note on the name**

Yes, the project is called `bhop_ascent` and the map is called `bhop_ascent` — it's one continuous climb, and the name earns itself. Nothing else to install, nothing to unpack, nothing to authenticate. Open it, lock in, and start the grind from 250 u/s.

Welcome to the spiral.

## Compatibility

**Bhop Browser Game** is a browser-native experience first and foremost — if your rig can run WebGL and hold a pointer lock, you're already in. There's no launcher to wrestle with, no peripheral ecosystem to appease. Just you, a keyboard, and a mouse that believes in you.

**Browsers:** Chromium-family browsers (Chrome, Edge, Brave, Opera) and Firefox are the sweet spots — pointer lock, the mouse wheel, and per-tick input distribution all behave themselves there. Safari will technically load the game, but its pointer-lock quirks and wheel-event cadence have a habit of eating strafe inputs mid-hop. If you're on Safari and your hops feel cursed, it isn't your technique.

** — your refresh rate doesn't matter.** This is the headline. The simulation is locked at a hard 1/ with an accumulator, and each frame's mouse movement is split evenly across the ticks it drives. A 240 display and a 60 display get identical air acceleration, identical gains, identical everything. Renderer interpolates between ticks so it stays buttery at any refresh. Your monitor refreshes faster than the sim runs — that's by design, not a bug.

**Input methods:** Any keyboard that can hold `W A S D`, `Space`, `Ctrl`/`C`, and `R`/`Q`/`Tab`/`Esc`/`F1`/`F2`/`F3`/`M` is welcome. The mouse wheel is bound to jump — a wheel with clean, distinct notches is your friend, because a mushy freewheel will cost you frame-perfect hops. Gamepads are not mapped; this is a keyboard-and-mouse ritual.

**No external dependencies.** No asset packs, no sample files, no downloads beyond the game itself. Audio cues are synthesised on the fly, geometry is generated at load, and the entire physics model is original. If your browser loads the page, you have everything the course will ever ask of you.

**Existing players of the course:** runs, splits, and personal bests live in `localStorage`, keyed to your browser profile. Clearing site data wipes them — the course remembers nothing, and neither will the void stage. Cross-browser sync is not implemented; your 825 u/s chain on Chrome stays on Chrome.

**Sources of friction, and what we won't do about them:** browser extensions that aggressively intercept keyboard or mouse events (some accessibility overlays, gesture blockers, or pointer-lock suppressors) will scramble your strafe sync and leave you wondering why `A`-turning feels like a wet noodle. Disable them for this origin. High-refresh-rate peripherals are fine, but low-latency mode or "dedicated pointer acceleration" software on your mouse will fight the game's own per-tick distribution — the sim wants raw deltas, not smoothed ones.

**The honest boundary:** this is a browser game. It runs where the browser runs and behaves where the browser behaves. We've built it to want nothing but a modern engine, a locked pointer, and a player who cares about their strafe sync — anything beyond that is you and the course.

## Credits

This one exists because a small crew kept missing the same jump on the same evening and decided to build the thing instead of complaining about it. The movement is hand-ported from the model — friction, ground acceleration, and that stubborn 30 u/s air wish cap — reconstructed from public documentation and a stack of old forum threads, then re-derived tick by tick until the numbers lined up. Every pad, beam, and spiral wall of `bhop_ascent` is original geometry: no Valve assets, no ripped maps, no borrowed textures. The renderer and module skeleton started life as a generic starter and has since been taken apart and rebuilt past recognition. Nobody on the crew is a professional game developer; everybody on the crew has opinions about tick alignment. If you find yourself reading this because you, too, have opinions about tick alignment — welcome, you are among friends, and the next hop is yours.

## License

Bhop Browser Game belongs to the players who run it. Take the movement model, bend it, build new maps on it, time your own routes — that's what it's there for. The whole arcade cabinet is open for you to tinker with, remix, and ship your own versions of, as long as you keep the same spirit: hand-earned, honest physics, no shortcuts baked into the code.

If you fork it into something new, a tip of the helmet back to this project is appreciated — not required, just good manners among runners. Race your version, post your splits, argue about the 30 u/s cap. That's the sport.