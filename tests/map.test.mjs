#!/usr/bin/env node
/**
 * Course validation. Run with:  node tests/map.test.mjs
 *
 * The course and the physics are separate modules; these checks make sure the
 * spiral is actually climbable by the real movement code: every pad rises, no
 * two pads overlap into a wall, every gap clears at ground speed, every rise
 * is under the jump apex, and a full straight-jump playthrough finishes.
 */
import assert from 'node:assert/strict';
import * as Physics from '../src/physics.js';
import * as Map from '../src/map.js';

const {
  TICK_DT, createPlayer, stepPlayer, horizontalSpeed, mergeConfig
} = Physics;

const course = Map.createCourse();
const cfg = mergeConfig();

function gapBetween(a, b) {
  var gx = Math.abs((a.min.x + a.max.x) / 2 - (b.min.x + b.max.x) / 2) - ((a.max.x - a.min.x) / 2 + (b.max.x - b.min.x) / 2);
  var gz = Math.abs((a.min.z + a.max.z) / 2 - (b.min.z + b.max.z) / 2) - ((a.max.z - a.min.z) / 2 + (b.max.z - b.min.z) / 2);
  return Math.max(gx, gz);
}

function onPad(p, pad) {
  var half = cfg.playerHalfWidth;
  return p.x + half > pad.x - pad.halfX && p.x - half < pad.x + pad.halfX &&
         p.z + half > pad.z - pad.halfZ && p.z - half < pad.z + pad.halfZ &&
         Math.abs(p.y - pad.y) < 2;
}

function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
    return true;
  } catch (err) {
    console.log(`FAIL ${name}`);
    const text = err && err.stack ? err.stack.split('\n').slice(0, 5).join('\n     ') : String(err);
    console.log('     ' + text);
    return false;
  }
}

const results = [];
const run = (name, fn) => results.push({ name, ok: test(name, fn) });

run('course is a spiral of at least five stages', () => {
  assert.ok(course.stages.length >= 5, `only ${course.stages.length} stages`);
  assert.ok(course.pads.length >= 25, `only ${course.pads.length} pads`);
});

run('every pad is strictly higher than the one before', () => {
  for (let i = 1; i < course.pads.length; i++) {
    assert.ok(course.pads[i].y > course.pads[i - 1].y,
      `pad ${i} (y=${course.pads[i].y}) not above pad ${i - 1} (y=${course.pads[i - 1].y})`);
  }
});

run('the climb spans at least 1200 units', () => {
  const climb = course.highestY - course.pads[0].y;
  assert.ok(climb >= 1200, `climb is only ${climb.toFixed(0)}`);
});

run('no two neighbouring pads overlap into a wall', () => {
  for (let i = 1; i < course.boxes.length; i++) {
    const g = gapBetween(course.boxes[i - 1], course.boxes[i]);
    assert.ok(g > 8, `pads ${i - 1}/${i} overlap (gap ${g.toFixed(1)})`);
  }
});

run('every hop is under the jump apex and fits the hull', () => {
  const analysis = Map.analyzeHops(course, {
    gravity: cfg.gravity, jumpVelocity: cfg.jumpVelocity, playerHalfWidth: cfg.playerHalfWidth
  });
  for (const h of analysis.hops) {
    assert.ok(h.reachesRise, `hop ${h.fromPad}->${h.toPad} rise ${h.rise.toFixed(1)} over apex`);
    assert.ok(h.fitsHull, `hop ${h.fromPad}->${h.toPad} pad too narrow for the hull`);
  }
});

run('every gap clears at ground speed (250 u/s)', () => {
  for (let i = 1; i < course.pads.length; i++) {
    const a = course.pads[i - 1], b = course.pads[i];
    const g = gapBetween(course.boxes[i - 1], course.boxes[i]);
    const airtime = Map.airtimeForRise(b.y - a.y, cfg.gravity, cfg.jumpVelocity);
    const reach = cfg.maxSpeed * airtime;
    assert.ok(reach > g + 10, `hop ${a.index}->${b.index}: reach ${reach.toFixed(0)} < gap ${g.toFixed(0)}`);
  }
});

run('a straight-jump playthrough finishes the whole course', () => {
  const player = createPlayer({
    x: course.spawn.x, y: course.spawn.y, z: course.spawn.z,
    yaw: course.spawn.yaw, config: cfg
  });
  const world = { boxes: course.boxes };
  let padIndex = 0;
  let ticks = 0;
  let respawns = 0;
  let phase = 'walk';

  for (let k = 0; k < 128 * 900 && padIndex < course.pads.length - 1; k++) {
    const cur = course.pads[padIndex];
    const target = course.pads[padIndex + 1];
    let cmd = {};
    let desiredYaw = player.yaw;
    if (!player.onGround) phase = 'walk';
    if (player.onGround) {
      const distToCentre = Math.hypot(cur.x - player.x, cur.z - player.z);
      const spd = horizontalSpeed(player);
      if (phase === 'walk') {
        // walk back to the pad centre and settle before launching
        if (distToCentre > 10) {
          desiredYaw = Math.atan2(cur.x - player.x, cur.z - player.z);
          cmd = { forward: spd < 80 };
        } else if (spd > 20) {
          cmd = {}; // let friction bleed the speed off
        } else {
          phase = 'run';
        }
      }
      if (phase === 'run') {
        desiredYaw = Math.atan2(target.x - player.x, target.z - player.z);
        const dx = Math.sin(desiredYaw), dz = Math.cos(desiredYaw);
        const tx = Math.abs(dx) > 1e-6 ? cur.halfX / Math.abs(dx) : 1e9;
        const tz = Math.abs(dz) > 1e-6 ? cur.halfZ / Math.abs(dz) : 1e9;
        const boundary = Math.min(tx, tz);
        const off = Math.hypot(player.x - cur.x, player.z - cur.z);
        const jump = boundary - off <= 18 && spd > 170;
        cmd = { forward: true, jump: jump };
      }
    } else {
      desiredYaw = Math.atan2(target.x - player.x, target.z - player.z);
      cmd = { forward: true };
    }
    let d = desiredYaw - player.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    player.yaw += Math.max(-0.3, Math.min(0.3, d));

    stepPlayer(player, cmd, world, TICK_DT);
    ticks++;

    if (player.landed) {
      if (onPad(player, target)) {
        padIndex = target.index;
        phase = 'walk';
      } else {
        respawns++;
        const cp = Map.checkpointForPad(course, padIndex);
        player.x = cp.x; player.y = cp.y; player.z = cp.z;
        player.vx = 0; player.vy = 0; player.vz = 0;
        padIndex = cp.padIndex;
        phase = 'walk';
      }
    }
    if (player.y < course.killY) {
      respawns++;
      const cp = Map.checkpointForPad(course, padIndex);
      player.x = cp.x; player.y = cp.y; player.z = cp.z;
      player.vx = 0; player.vy = 0; player.vz = 0;
      padIndex = cp.padIndex;
      phase = 'walk';
    }
  }
  assert.equal(padIndex, course.pads.length - 1,
    `run stalled at pad ${padIndex}/${course.pads.length - 1} with ${respawns} respawns`);
  console.log(`     finished in ${(ticks * TICK_DT).toFixed(1)}s with ${respawns} respawns`);
});

run('checkpoints are ordered and cover every stage', () => {
  assert.ok(course.checkpoints.length >= course.stages.length,
    `${course.checkpoints.length} checkpoints for ${course.stages.length} stages`);
  for (let i = 1; i < course.checkpoints.length; i++) {
    assert.ok(course.checkpoints[i].padIndex > course.checkpoints[i - 1].padIndex, 'checkpoint pad order');
  }
});

run('best times round-trip through injected storage', () => {
  const mem = (() => {
    const store = Object.create(null);
    return { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  })();
  assert.equal(Map.loadBest(mem, course.key), null);
  assert.ok(Map.saveBest(mem, course.key, { timeMs: 61234.5, topSpeed: 812.3, finishedAt: '2026-01-01T00:00:00.000Z' }));
  const best = Map.loadBest(mem, course.key);
  assert.equal(best.timeMs, 61235);
  assert.equal(best.topSpeed, 812.3);
  assert.ok(Map.isBetter({ timeMs: 50000 }, best));
  assert.ok(!Map.isBetter({ timeMs: 70000 }, best));
});

run('best-time key is namespaced by the course key', () => {
  assert.equal(Map.bestStorageKey('bhop_ascent'), 'bhop.best.bhop_ascent');
  assert.equal(Map.bestStorageKey('other'), 'bhop.best.other');
});

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
if (passed !== results.length) process.exitCode = 1;
