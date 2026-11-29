#!/usr/bin/env node
/**
 * Movement verification. Run with:  node tests/physics.test.mjs
 *
 * Imports src/physics.js directly (it is a plain ES-importable module that
 * also exposes globals) and drives the real movement code - no mocks, no DOM.
 */
import assert from 'node:assert/strict';
import * as Physics from '../src/physics.js';

const {
  TICK_DT, TICK_RATE, createPlayer, createSimulation, stepPlayer, stepFrame,
  queueMouse, mergeConfig, snapshot, interpolateSnapshot, horizontalSpeed
} = Physics;

const FLAT_WORLD = {
  boxes: [{ min: { x: -1e7, y: -1000, z: -1e7 }, max: { x: 1e7, y: 0, z: 1e7 } }]
};

function makePlayer(overrides = {}) {
  return createPlayer(Object.assign({
    x: 0, y: 0.01, z: 0,
    vx: 250, vy: 0, vz: 0,
    yaw: Math.PI / 2, // forward = +X
    config: mergeConfig()
  }, overrides));
}

function angleDelta(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// Best per-tick wish offset (from the velocity direction) for a given speed.
// This is what a skilled player hunts for with the mouse: point the strafe
// almost sideways and let the mouse rotate it bit by bit.
function bestWishOffset(speed, cfg) {
  let best = { phi: 0, nv: speed };
  for (let deg = 30; deg <= 90; deg += 0.25) {
    const phi = (deg * Math.PI) / 180;
    const addSpeed = Math.min(cfg.maxSpeed, cfg.airWishSpeedCap) - speed * Math.cos(phi);
    if (addSpeed <= 0) continue;
    const a = Math.min(cfg.airAccelerate * cfg.maxSpeed * TICK_DT, addSpeed);
    const nv = Math.sqrt(speed * speed + a * a + 2 * speed * a * Math.cos(phi));
    if (nv > best.nv) best = { phi, nv };
  }
  return best.phi;
}

/**
 * Drive one hop chain at 128Hz (one frame per tick), feeding only key states
 * and mouse deltas. "side" alternates every landing: hold D with the mouse
 * turning one way, then A with it turning the other.
 *
 * The mouse is steered toward the best wish offset, capped at maxTurn per tick;
 * that is the same information a human reads off the screen.
 */
function strafeChain({ hops = 8, startSpeed = 250, maxTurnDeg = 3, useW = false, autoHop = false, cfg = mergeConfig() } = {}) {
  const player = createPlayer({ x: 0, y: 0.01, z: 0, vx: startSpeed, vz: 0, yaw: Math.PI / 2, config: cfg });
  const sim = createSimulation(player, FLAT_WORLD, { autoHop });
  const maxTurn = (maxTurnDeg * Math.PI) / 180;
  const speeds = [];
  let side = 1;
  let lastOnGround = true;
  const maxTicks = TICK_RATE * 120;

  for (let t = 0; t < maxTicks && speeds.length < hops; t++) {
    let dx = 0;
    if (!useW && !player.onGround) {
      const speed = horizontalSpeed(player);
      const velAngle = Math.atan2(player.vz, player.vx);
      const phi = bestWishOffset(speed, cfg);
      const wishAngle = velAngle + side * phi;
      // Held key -> yaw mapping: D (side +1) wishes along (PI - yaw), A along (-yaw).
      const desiredYaw = side > 0 ? Math.PI - wishAngle : -wishAngle;
      let d = angleDelta(player.yaw, desiredYaw);
      if (d > maxTurn) d = maxTurn;
      if (d < -maxTurn) d = -maxTurn;
      // applyLook does yaw -= dx * sensitivity
      dx = -d / sim.mouseSensitivity;
    }
    if (dx !== 0) queueMouse(sim, dx, 0);
    const cmd = useW
      ? { forward: true, jump: true }
      : (side > 0 ? { right: true, jump: true } : { left: true, jump: true });
    stepFrame(sim, TICK_DT, cmd);
    if (player.onGround && !lastOnGround) {
      speeds.push(horizontalSpeed(player));
      side = -side;
    }
    lastOnGround = player.onGround;
  }
  return { speeds, player, sim };
}

function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
    return true;
  } catch (err) {
    console.log(`FAIL ${name}`);
    const text = err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n     ') : String(err);
    console.log('     ' + text);
    return false;
  }
}

const results = [];
function run(name, fn) {
  const ok = test(name, fn);
  results.push({ name, ok });
}

// ---------------------------------------------------------------------------
// 1. Alternating strafe chain, 250 -> 800+
// ---------------------------------------------------------------------------
run('8 alternating strafe hops carry 250 -> 800+ u/s', () => {
  const { speeds } = strafeChain({ hops: 8, startSpeed: 250 });
  assert.ok(speeds.length >= 8, `only landed ${speeds.length} hops`);
  const series = speeds.slice(0, 8).map((s) => s.toFixed(1));
  assert.ok(speeds[7] > 800, `final speed ${speeds[7].toFixed(1)} not above 800 (series: ${series.join(', ')})`);
  for (let i = 1; i < 8; i++) {
    assert.ok(speeds[i] > speeds[i - 1], `hop ${i} did not gain (series: ${series.join(', ')})`);
  }
  console.log(`     series: 250 -> ${series.join(' -> ')}`);
});

// ---------------------------------------------------------------------------
// 2. Holding only W gains nothing
// ---------------------------------------------------------------------------
run('holding only W never gains horizontal speed', () => {
  const { speeds } = strafeChain({ hops: 8, startSpeed: 250, useW: true });
  assert.ok(speeds.length >= 8, `only landed ${speeds.length} hops`);
  for (let i = 0; i < 8; i++) {
    assert.ok(Math.abs(speeds[i] - 250) < 1e-9, `W-only hop ${i} gained ${(speeds[i] - 250).toFixed(4)}`);
  }
});

// ---------------------------------------------------------------------------
// 3. 60Hz vs 240Hz: identical tick results
// ---------------------------------------------------------------------------
function frameRun({ frameHz, seconds, mousePerSecond, keyForElapsed, startVx = 250, startVz = 0 }) {
  const player = makePlayer({ vx: startVx, vz: startVz, yaw: Math.PI / 2 });
  const sim = createSimulation(player, FLAT_WORLD, { autoHop: false });
  const trace = [];
  sim.onTick = (p) => {
    trace.push(snapshot(p));
  };
  const frameDt = 1 / frameHz;
  const frames = Math.round(seconds * frameHz);
  for (let f = 0; f < frames; f++) {
    const elapsed = f / frameHz;
    queueMouse(sim, mousePerSecond * frameDt, 0);
    stepFrame(sim, frameDt, keyForElapsed(elapsed));
  }
  return { trace, player, ticks: sim.tickCount, sim };
}

run('60Hz and 240Hz produce identical per-tick results', () => {
  // Key changes land on whole seconds, which are exact frame and tick
  // boundaries for both rates, so both runs feed the same key sequence.
  const keyForElapsed = (t) => {
    const phase = Math.floor(t);
    if (phase % 3 === 1) return { left: true, jump: true };
    return { right: true, jump: true };
  };
  const a = frameRun({ frameHz: 60, seconds: 4, mousePerSecond: 420, keyForElapsed });
  const b = frameRun({ frameHz: 240, seconds: 4, mousePerSecond: 420, keyForElapsed });
  assert.equal(a.ticks, b.ticks, `tick counts differ: ${a.ticks} vs ${b.ticks}`);
  assert.equal(a.ticks, 4 * TICK_RATE, `expected ${4 * TICK_RATE} ticks, got ${a.ticks}`);
  assert.equal(a.trace.length, b.trace.length, 'trace lengths differ');
  for (let i = 0; i < a.trace.length; i++) {
    const x = a.trace[i], y = b.trace[i];
    for (const key of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch']) {
      assert.ok(Math.abs(x[key] - y[key]) < 1e-9,
        `tick ${i} ${key}: ${x[key]} != ${y[key]}`);
    }
  }
});

run('59.94Hz and 360Hz also agree with 60/240', () => {
  const keyForElapsed = (t) => (Math.floor(t) % 2 === 0 ? { right: true, jump: true } : { left: true, jump: true });
  const ref = frameRun({ frameHz: 60, seconds: 2, mousePerSecond: 300, keyForElapsed });
  for (const hz of [59.94, 144, 360]) {
    const other = frameRun({ frameHz: hz, seconds: 2, mousePerSecond: 300, keyForElapsed });
    assert.equal(other.trace.length, ref.trace.length, `${hz}Hz tick count`);
    const last = ref.trace.length - 1;
    const x = ref.trace[last], y = other.trace[last];
    for (const key of ['x', 'z', 'vx', 'vz', 'yaw']) {
      assert.ok(Math.abs(x[key] - y[key]) < 1e-8, `${hz}Hz final ${key}: ${x[key]} != ${y[key]}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. A frame that spans several ticks splits its mouse evenly
// ---------------------------------------------------------------------------
run('a frame spanning 4 ticks splits its mouse evenly (32Hz vs 128Hz)', () => {
  const keyForElapsed = () => ({ right: true, jump: true });
  const one = frameRun({ frameHz: 128, seconds: 1, mousePerSecond: 384, keyForElapsed });
  const four = frameRun({ frameHz: 32, seconds: 1, mousePerSecond: 384, keyForElapsed });
  assert.equal(one.ticks, four.ticks);
  assert.equal(one.trace.length, four.trace.length);
  for (let i = 0; i < one.trace.length; i++) {
    assert.ok(Math.abs(one.trace[i].yaw - four.trace[i].yaw) < 1e-9, `tick ${i} yaw drift`);
    assert.ok(Math.abs(one.trace[i].vx - four.trace[i].vx) < 1e-9, `tick ${i} vx drift`);
    assert.ok(Math.abs(one.trace[i].vz - four.trace[i].vz) < 1e-9, `tick ${i} vz drift`);
  }
});

// ---------------------------------------------------------------------------
// 5. The 30 u/s air wish cap and the addspeed rule
// ---------------------------------------------------------------------------
run('air accelerate clamps wishspeed to 30 and skips addspeed <= 0', () => {
  // Airborne at 250 along +X. Wishing forward can add nothing (addspeed < 0).
  const p = makePlayer({ y: 100, vx: 250, vz: 0, onGround: false });
  const before = horizontalSpeed(p);
  const ev = stepPlayer(p, { forward: true }, { boxes: [] }, TICK_DT);
  assert.ok(Math.abs(horizontalSpeed(p) - before) < 1e-12, 'forward wish added speed in air');
  assert.equal(ev.speedAfter, before);

  // A perpendicular wish still gains, but per tick no more than the 30 cap
  // allows: sqrt(v^2 + 30^2) - v. With a large enough accel it reaches that
  // bound exactly; it can never exceed it.
  const q = makePlayer({ y: 100, vx: 250, vz: 0, onGround: false });
  stepPlayer(q, { right: true }, { boxes: [] }, TICK_DT);
  const gain = horizontalSpeed(q) - 250;
  const speedBound = Math.sqrt(250 * 250 + 30 * 30);
  const bound = speedBound - 250;
  assert.ok(gain > 0 && gain <= bound + 1e-9, `perpendicular gain ${gain} outside (0, ${bound}]`);

  // Even an absurdly high accel cannot exceed the cap: the per-tick speed
  // lands exactly on sqrt(v^2 + 30^2), never above it.
  const fast = makePlayer({ y: 100, vx: 250, vz: 0, onGround: false, config: mergeConfig({ airAccelerate: 1000 }) });
  stepPlayer(fast, { right: true }, { boxes: [] }, TICK_DT);
  assert.ok(horizontalSpeed(fast) <= speedBound + 1e-6, `capped accel exceeded the 30 u/s wish`);
});

// ---------------------------------------------------------------------------
// 6. Tick order: jump before friction
// ---------------------------------------------------------------------------
run('tick order: a frame-perfect hop pays no friction', () => {
  const grounded = makePlayer({ y: 0.01, vx: 250, vz: 0, onGround: true });
  const hop = makePlayer({ y: 0.01, vx: 250, vz: 0, onGround: true });
  stepPlayer(grounded, {}, FLAT_WORLD, TICK_DT);
  const jumped = stepPlayer(hop, { jump: true }, FLAT_WORLD, TICK_DT);
  assert.ok(jumped.jumped, 'jump flag not set');
  assert.ok(horizontalSpeed(hop) > 249.999, `jump lost speed to friction: ${horizontalSpeed(hop)}`);
  assert.ok(horizontalSpeed(grounded) < 249.5, `ground friction did not apply: ${horizontalSpeed(grounded)}`);
});

// ---------------------------------------------------------------------------
// 7. Interpolation
// ---------------------------------------------------------------------------
run('interpolation between tick snapshots is continuous', () => {
  const a = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 100, yaw: 0.1, pitch: 0, onGround: true, ducking: false, height: 72, eyeHeight: 62 };
  const b = { x: 10, y: 0, z: 0, vx: 0, vy: 0, vz: 100, yaw: 0.3, pitch: 0, onGround: true, ducking: false, height: 72, eyeHeight: 62 };
  const mid = interpolateSnapshot(a, b, 0.5);
  assert.ok(Math.abs(mid.x - 5) < 1e-12);
  assert.ok(Math.abs(mid.yaw - 0.2) < 1e-12);
});

// ---------------------------------------------------------------------------
// 8. Auto-hop only re-jumps
// ---------------------------------------------------------------------------
run('auto-hop re-jumps on landing without touching direction or speed', () => {
  // Drop the player so the first grounded tick is a genuine landing; auto-hop
  // must re-jump it, leaving velocity and yaw untouched.
  const withHop = makePlayer({ y: 30, vx: 150, vz: 80, onGround: false });
  const without = makePlayer({ y: 30, vx: 150, vz: 80, onGround: false });
  const simA = createSimulation(withHop, FLAT_WORLD, { autoHop: true });
  const simB = createSimulation(without, FLAT_WORLD, { autoHop: false });
  let hops = 0;
  for (let i = 0; i < 400; i++) {
    stepFrame(simA, TICK_DT, {});
    if (withHop.jumped) hops++;
    if (withHop.jumped && withHop.y > 5) break;
  }
  for (let i = 0; i < 400; i++) {
    stepFrame(simB, TICK_DT, {});
    if (without.onGround) break;
  }
  assert.ok(hops > 0, 'auto-hop never re-jumped after landing');
  assert.ok(Math.abs(withHop.vx - 150) < 1e-9 && Math.abs(withHop.vz - 80) < 1e-9,
    `auto-hop altered velocity: ${withHop.vx}, ${withHop.vz}`);
  assert.ok(Math.abs(withHop.yaw - Math.PI / 2) < 1e-12, 'auto-hop altered yaw');
  assert.ok(without.onGround || Math.abs(without.y) < 0.02, 'non-auto-hop player did not settle');
});

// ---------------------------------------------------------------------------
// 9. Fixed tick size
// ---------------------------------------------------------------------------
run('simulation tick is exactly 1/128s', () => {
  assert.equal(TICK_RATE, 128);
  assert.equal(TICK_DT, 1 / 128);
});

// ---------------------------------------------------------------------------
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
if (passed !== results.length) process.exitCode = 1;
