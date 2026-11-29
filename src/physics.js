/*!
 * bhop_ascent - physics
 *
 * Pure, deterministic movement simulation. No DOM, no rendering, no timers.
 * Runs at a fixed 128Hz tick. Works as a classic browser script (exposes
 * globalThis.BhopPhysics) and as a Node module (importable directly).
 *
 * Tick order (per tick):
 *   half gravity -> jump -> friction -> accelerate -> move -> categorise -> half gravity
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    // Static named assignments so Node's ESM lexer can expose named imports.
    module.exports = api;
    module.exports.TICK_RATE = api.TICK_RATE;
    module.exports.TICK_DT = api.TICK_DT;
    module.exports.DEFAULTS = api.DEFAULTS;
    module.exports.mergeConfig = api.mergeConfig;
    module.exports.createPlayer = api.createPlayer;
    module.exports.clonePlayer = api.clonePlayer;
    module.exports.snapshot = api.snapshot;
    module.exports.interpolateSnapshot = api.interpolateSnapshot;
    module.exports.horizontalSpeed = api.horizontalSpeed;
    module.exports.speed3 = api.speed3;
    module.exports.wishDirection = api.wishDirection;
    module.exports.stepPlayer = api.stepPlayer;
    module.exports.theoreticalAirGain = api.theoreticalAirGain;
    module.exports.bestAirGain = api.bestAirGain;
    module.exports.createSimulation = api.createSimulation;
    module.exports.queueMouse = api.queueMouse;
    module.exports.stepFrame = api.stepFrame;
    module.exports.teleportPlayer = api.teleportPlayer;
    module.exports.applyLook = api.applyLook;
    module.exports.canStand = api.canStand;
  }
  if (root && typeof root === 'object') {
    root.BhopPhysics = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TICK_RATE = 128;
  var TICK_DT = 1 / TICK_RATE;

  // Movement constants. "unit" = 1 world unit, "second" = 1 second of sim time.
  var DEFAULTS = Object.freeze({
    gravity: 800,            // units / s^2
    jumpVelocity: 301.993,   // impulses the player ~57 units high
    maxSpeed: 250,           // ground wish speed
    airAccelerate: 20,       // air acceleration constant
    groundAccelerate: 5.5,   // ground acceleration constant
    friction: 4.4,
    stopSpeed: 100,
    airWishSpeedCap: 30,     // the whole skill ceiling
    duckSpeedScale: 0.34,
    terminalVelocity: 1600,
    playerHalfWidth: 16,
    standHeight: 72,
    duckHeight: 36,
    eyeHeightStand: 62,
    eyeHeightDuck: 30,
    epsilon: 1e-6
  });

  function mergeConfig(overrides) {
    if (!overrides) return Object.assign({}, DEFAULTS);
    var cfg = Object.assign({}, DEFAULTS);
    for (var k in overrides) {
      if (Object.prototype.hasOwnProperty.call(overrides, k)) cfg[k] = overrides[k];
    }
    return cfg;
  }

  function createPlayer(opts) {
    opts = opts || {};
    var cfg = opts.config || DEFAULTS;
    var player = {
      x: opts.x || 0,
      y: opts.y || 0,
      z: opts.z || 0,
      vx: opts.vx || 0,
      vy: opts.vy || 0,
      vz: opts.vz || 0,
      yaw: opts.yaw || 0,
      pitch: opts.pitch || 0,
      onGround: opts.onGround === undefined ? true : !!opts.onGround,
      ducking: false,
      height: cfg.standHeight,
      eyeHeight: cfg.eyeHeightStand,
      // per-tick event flags
      jumped: false,
      landed: false,
      config: cfg
    };
    return player;
  }

  function clonePlayer(p) {
    return {
      x: p.x, y: p.y, z: p.z,
      vx: p.vx, vy: p.vy, vz: p.vz,
      yaw: p.yaw, pitch: p.pitch,
      onGround: p.onGround,
      ducking: p.ducking,
      height: p.height,
      eyeHeight: p.eyeHeight,
      jumped: !!p.jumped,
      landed: !!p.landed,
      config: p.config
    };
  }

  // Copy only the simulation fields used for interpolation / snapshots.
  function snapshot(p) {
    return {
      x: p.x, y: p.y, z: p.z,
      vx: p.vx, vy: p.vy, vz: p.vz,
      yaw: p.yaw, pitch: p.pitch,
      onGround: p.onGround,
      ducking: p.ducking,
      height: p.height,
      eyeHeight: p.eyeHeight
    };
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function shortestAngle(a, b) {
    var d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function interpolateSnapshot(a, b, t) {
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      z: lerp(a.z, b.z, t),
      vx: lerp(a.vx, b.vx, t),
      vy: lerp(a.vy, b.vy, t),
      vz: lerp(a.vz, b.vz, t),
      yaw: a.yaw + shortestAngle(a.yaw, b.yaw) * t,
      pitch: lerp(a.pitch, b.pitch, t),
      onGround: t < 1 ? a.onGround : b.onGround,
      ducking: t < 0.5 ? a.ducking : b.ducking,
      height: lerp(a.height, b.height, t),
      eyeHeight: lerp(a.eyeHeight, b.eyeHeight, t)
    };
  }

  function horizontalSpeed(p) {
    return Math.sqrt(p.vx * p.vx + p.vz * p.vz);
  }

  function speed3(p) {
    return Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
  }

  // Unit wish direction from yaw + keys. forward = (sin yaw, cos yaw),
  // right = (-cos yaw, sin yaw) so that "D" moves toward screen-right with the
  // camera rig used by the renderer.
  function wishDirection(yaw, cmd) {
    var fx = Math.sin(yaw), fz = Math.cos(yaw);
    var rx = -Math.cos(yaw), rz = Math.sin(yaw);
    var wx = 0, wz = 0;
    if (cmd.forward) { wx += fx; wz += fz; }
    if (cmd.back) { wx -= fx; wz -= fz; }
    if (cmd.right) { wx += rx; wz += rz; }
    if (cmd.left) { wx -= rx; wz -= rz; }
    var len = Math.sqrt(wx * wx + wz * wz);
    if (len > 1e-9) { wx /= len; wz /= len; }
    return { x: wx, z: wz, length: len };
  }

  function applyFriction(p, cfg, dt) {
    var speed = horizontalSpeed(p);
    if (speed < 0.1) {
      p.vx = 0;
      p.vz = 0;
      return;
    }
    var control = Math.max(speed, cfg.stopSpeed);
    var drop = control * cfg.friction * dt;
    var newSpeed = Math.max(0, speed - drop);
    if (newSpeed !== speed) {
      var scale = newSpeed / speed;
      p.vx *= scale;
      p.vz *= scale;
    }
  }

  function accelerate(p, wx, wz, wishspeed, accel, cfg, dt) {
    var currentSpeed = p.vx * wx + p.vz * wz;
    var addSpeed = wishspeed - currentSpeed;
    if (addSpeed <= 0) return;
    var accelSpeed = accel * dt * wishspeed;
    if (accelSpeed > addSpeed) accelSpeed = addSpeed;
    p.vx += accelSpeed * wx;
    p.vz += accelSpeed * wz;
  }

  function airAccelerate(p, wx, wz, wishspeed, cfg, dt) {
    // The 30 u/s wish cap - the entire skill ceiling.
    var wishspd = Math.min(wishspeed, cfg.airWishSpeedCap);
    var currentSpeed = p.vx * wx + p.vz * wz;
    var addSpeed = wishspd - currentSpeed;
    if (addSpeed <= 0) return;
    var accelSpeed = cfg.airAccelerate * dt * wishspeed;
    if (accelSpeed > addSpeed) accelSpeed = addSpeed;
    p.vx += accelSpeed * wx;
    p.vz += accelSpeed * wz;
  }

  // Theoretical maximum horizontal speed gain for one airborne tick at a given
  // speed (wish exactly perpendicular, acceleration unclamped).
  function theoreticalAirGain(speed, cfg, dt) {
    cfg = cfg || DEFAULTS;
    dt = dt || TICK_DT;
    var accelSpeed = Math.min(cfg.airAccelerate * dt * cfg.maxSpeed, cfg.airWishSpeedCap);
    return Math.sqrt(speed * speed + accelSpeed * accelSpeed) - speed;
  }

  // The per-tick gain actually available when the wish is held at the best
  // angle for the given speed. Used by the HUD's strafe-sync meter as the
  // theoretical ceiling for a tick.
  function bestAirGain(speed, cfg, dt) {
    cfg = cfg || DEFAULTS;
    dt = dt || TICK_DT;
    var best = 0;
    for (var deg = 0; deg <= 90; deg += 1) {
      var phi = (deg * Math.PI) / 180;
      var add = Math.min(cfg.maxSpeed, cfg.airWishSpeedCap) - speed * Math.cos(phi);
      if (add <= 0) continue;
      var a = Math.min(cfg.airAccelerate * dt * cfg.maxSpeed, add);
      var nv = Math.sqrt(speed * speed + a * a + 2 * speed * a * Math.cos(phi));
      if (nv - speed > best) best = nv - speed;
    }
    return best;
  }

  function overlapPlayerXZ(p, box, halfWidth, eps) {
    return (p.x + halfWidth > box.min.x + eps) &&
           (p.x - halfWidth < box.max.x - eps) &&
           (p.z + halfWidth > box.min.z + eps) &&
           (p.z - halfWidth < box.max.z - eps);
  }

  function boxBlocksAtHeight(p, box, halfWidth, height, eps) {
    if (!overlapPlayerXZ(p, box, halfWidth, eps)) return false;
    return (p.y < box.max.y - eps) && (p.y + height > box.min.y + eps);
  }

  function canStand(p, boxes, cfg) {
    var halfWidth = cfg.playerHalfWidth - 0.5;
    for (var i = 0; i < boxes.length; i++) {
      if (boxBlocksAtHeight(p, boxes[i], halfWidth, cfg.standHeight, cfg.epsilon)) return false;
    }
    return true;
  }

  function updateDucking(p, cmd, world, cfg) {
    if (cmd.duck) {
      p.ducking = true;
    } else if (p.ducking) {
      var boxes = (world && world.boxes) || [];
      if (canStand(p, boxes, cfg)) p.ducking = false;
    }
    p.height = p.ducking ? cfg.duckHeight : cfg.standHeight;
    p.eyeHeight = p.ducking ? cfg.eyeHeightDuck : cfg.eyeHeightStand;
  }

  function resolveHorizontal(p, boxes, cfg, axis) {
    var halfWidth = cfg.playerHalfWidth;
    var eps = cfg.epsilon;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      // Vertical overlap (feet .. head) and the other horizontal axis.
      var vertical = (p.y < box.max.y - eps) && (p.y + p.height > box.min.y + eps);
      if (!vertical) continue;
      if (axis === 'x') {
        var zOverlap = (p.z + halfWidth > box.min.z + eps) && (p.z - halfWidth < box.max.z - eps);
        if (!zOverlap) continue;
        if (p.x + halfWidth > box.min.x + eps && p.x - halfWidth < box.max.x - eps) {
          if (p.vx > 0) p.x = box.min.x - halfWidth;
          else if (p.vx < 0) p.x = box.max.x + halfWidth;
          else {
            // resolve toward the nearest face
            var toLeft = Math.abs((p.x + halfWidth) - box.min.x);
            var toRight = Math.abs(box.max.x - (p.x - halfWidth));
            p.x = toLeft < toRight ? box.min.x - halfWidth : box.max.x + halfWidth;
          }
          p.vx = 0;
        }
      } else {
        var xOverlap = (p.x + halfWidth > box.min.x + eps) && (p.x - halfWidth < box.max.x - eps);
        if (!xOverlap) continue;
        if (p.z + halfWidth > box.min.z + eps && p.z - halfWidth < box.max.z - eps) {
          if (p.vz > 0) p.z = box.min.z - halfWidth;
          else if (p.vz < 0) p.z = box.max.z + halfWidth;
          else {
            var toNear = Math.abs((p.z + halfWidth) - box.min.z);
            var toFar = Math.abs(box.max.z - (p.z - halfWidth));
            p.z = toNear < toFar ? box.min.z - halfWidth : box.max.z + halfWidth;
          }
          p.vz = 0;
        }
      }
    }
  }

  function resolveVertical(p, boxes, cfg, oldY) {
    var halfWidth = cfg.playerHalfWidth;
    var eps = cfg.epsilon;
    var newY = p.y;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      if (!overlapPlayerXZ(p, box, halfWidth, eps)) continue;
      if (p.vy <= 0 && oldY >= box.max.y - 0.01 && newY < box.max.y) {
        // A real landing needs downward travel; settling by 0.001 units on a
        // resting tick is not a landing, and must not trigger auto-hop.
        if (oldY - newY > 0.05) p.landed = true;
        p.y = box.max.y;
        p.vy = 0;
        p.onGround = true;
      } else if (p.vy > 0 && oldY + p.height <= box.min.y + 0.01 && newY + p.height > box.min.y) {
        p.y = box.min.y - p.height;
        p.vy = 0;
      }
    }
  }

  // Returns the surface height directly beneath the feet, if any box's top is
  // within `tolerance` of the feet and the hull overlaps it horizontally.
  function supportHeight(p, boxes, halfWidth, tolerance) {
    var best = null;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      if (!overlapPlayerXZ(p, box, halfWidth, 1e-4)) continue;
      var top = box.max.y;
      if (top <= p.y + 0.05 && top >= p.y - tolerance) {
        if (best === null || top > best) best = top;
      }
    }
    return best;
  }

  function movePlayer(p, world, cfg, dt) {
    var boxes = (world && world.boxes) || [];
    p.x += p.vx * dt;
    resolveHorizontal(p, boxes, cfg, 'x');
    p.z += p.vz * dt;
    resolveHorizontal(p, boxes, cfg, 'z');

    var wasOnGround = p.onGround;
    var oldY = p.y;
    p.onGround = false;
    p.y += p.vy * dt;
    resolveVertical(p, boxes, cfg, oldY);

    // Sticking to a pad: if we were grounded and this move did not land us,
    // either we walked off the edge (no support under the hull) or we are
    // still standing on it and gravity only dropped us by a sliver this tick.
    if (wasOnGround && !p.onGround && p.vy <= 0) {
      var support = supportHeight(p, boxes, cfg.playerHalfWidth, Math.max(0.25, Math.abs(p.vy * dt) + 0.05));
      if (support !== null) {
        p.y = support;
        p.vy = 0;
        p.onGround = true;
      }
    }
  }

  function copyCommand(cmd) {
    cmd = cmd || {};
    return {
      forward: !!cmd.forward,
      back: !!cmd.back,
      left: !!cmd.left,
      right: !!cmd.right,
      jump: !!cmd.jump,
      duck: !!cmd.duck
    };
  }

  /**
   * Advance the player exactly one 1/128s tick.
   * Returns event info: { jumped, landed, speedBefore, speedAfter }.
   */
  function stepPlayer(p, cmd, world, dt) {
    var cfg = p.config || DEFAULTS;
    dt = dt || TICK_DT;
    cmd = cmd || {};
    p.jumped = false;
    p.landed = false;

    var speedBefore = horizontalSpeed(p);

    // 1. half gravity
    p.vy -= cfg.gravity * dt * 0.5;

    // 2. jump (before friction, so the takeoff tick never pays friction)
    if (p.onGround && cmd.jump) {
      p.vy = cfg.jumpVelocity;
      p.onGround = false;
      p.jumped = true;
    }

    // 3. friction
    if (p.onGround) applyFriction(p, cfg, dt);

    // ducking changes the hull (rendering uses eyeHeight, tests use height)
    updateDucking(p, cmd, world, cfg);

    // 4. accelerate (ground or air)
    var wish = wishDirection(p.yaw, cmd);
    var airAccelerated = false;
    var acceleratedInAir = false;
    if (wish.length > 0) {
      if (p.onGround) {
        var groundWish = cfg.maxSpeed * (p.ducking ? cfg.duckSpeedScale : 1);
        accelerate(p, wish.x, wish.z, groundWish, cfg.groundAccelerate, cfg, dt);
      } else {
        acceleratedInAir = true;
        airAccelerated = airAccelerate(p, wish.x, wish.z, cfg.maxSpeed, cfg, dt) > 0;
      }
    }

    // 5. move + collide. This also sets onGround/landed: the vertical pass
    // snaps the feet onto a pad surface and flags the landing, and a player
    // who walks off an edge leaves onGround clear because no surface is hit.
    movePlayer(p, world, cfg, dt);

    // 6. categorise: onGround is authoritative after the move pass. Clamp the
    // fall speed so a long drop can never tunnel through a pad.
    if (p.vy < -cfg.terminalVelocity) p.vy = -cfg.terminalVelocity;
    // 7. half gravity
    p.vy -= cfg.gravity * dt * 0.5;

    var speedAfter = horizontalSpeed(p);
    return {
      jumped: p.jumped,
      landed: p.landed,
      speedBefore: speedBefore,
      speedAfter: speedAfter,
      onGround: p.onGround,
      airAccelerated: airAccelerated,
      acceleratedInAir: acceleratedInAir,
      airGain: speedAfter - speedBefore,
      theoreticalAirGain: p.onGround ? 0 : theoreticalAirGain(speedBefore, cfg, dt)
    };
  }

  /**
   * Frame-driven simulation helper.
   *
   * Real frame time goes into an accumulator that is drained in fixed 1/128s
   * ticks. Mouse movement is queued with the frame's duration and handed out
   * across the ticks the frame drives; when a frame covers an exact number of
   * ticks that is precisely "split the frame's delta evenly across its ticks".
   * A frame that lands between ticks carries its remainder to the next frame,
   * so the same mouse distance per second and the same key sequence produce the
   * same per-tick input - and therefore the same tick results - on a 60Hz and
   * a 240Hz display.
   */
  function createSimulation(player, world, options) {
    options = options || {};
    var sim = {
      player: player,
      world: world || { boxes: [] },
      accumulator: 0,
      // mouse queued for the frame about to be stepped
      pendingMouseX: 0,
      pendingMouseY: 0,
      // mouse outstanding inside the tick currently being assembled
      partialMouseX: 0,
      partialMouseY: 0,
      timeFed: 0,
      tickCount: 0,
      ticksLastFrame: 0,
      autoHop: options.autoHop !== undefined ? !!options.autoHop : true,
      // true when the previous tick ended by touching down. Auto-hop only
      // re-jumps a fresh landing - never a player resting on a pad - so a
      // run-up from standstill stays possible.
      justLanded: false,
      // called as onTick(player, events, tickIndex) after every tick; optional
      onTick: options.onTick || null,
      prevSnapshot: snapshot(player),
      snapshot: snapshot(player),
      mouseSensitivity: options.mouseSensitivity === undefined ? 0.0022 : options.mouseSensitivity,
      pitchLimit: (89 * Math.PI) / 180
    };
    return sim;
  }

  function queueMouse(sim, dx, dy) {
    sim.pendingMouseX += dx || 0;
    sim.pendingMouseY += dy || 0;
  }

  function applyLook(sim, dx, dy) {
    var p = sim.player;
    p.yaw -= dx * sim.mouseSensitivity;
    p.pitch -= dy * sim.mouseSensitivity;
    if (p.pitch > sim.pitchLimit) p.pitch = sim.pitchLimit;
    if (p.pitch < -sim.pitchLimit) p.pitch = -sim.pitchLimit;
    // keep yaw bounded for numerical sanity
    if (p.yaw > Math.PI * 1e4 || p.yaw < -Math.PI * 1e4) {
      p.yaw = p.yaw % (Math.PI * 2);
    }
  }

  /**
   * Feed one rendered frame. dt is the real frame time in seconds; cmd is the
   * command sampled for the frame; the frame's mouse delta was queued with
   * queueMouse(). Returns the number of ticks run.
   *
   * The frame's mouse delta is divided across the tick intervals it overlaps,
   * in proportion to the overlap. A frame that covers n whole ticks therefore
   * gives each of those ticks exactly 1/n of its delta - "split evenly across
   * the ticks it drives" - and the fractional slice at the frame's edges is
   * carried into the neighbouring ticks rather than being dumped into one of
   * them. The upshot is that the per-tick mouse delta depends only on how fast
   * the mouse moved, never on the frame length, so 60Hz and 240Hz produce
   * byte-identical tick results for the same input.
   */
  function stepFrame(sim, dt, cmd) {
    if (!(dt > 0)) return 0;
    // Guard against giant stalls (tab switch) - never simulate more than 0.25s.
    if (dt > 0.25) dt = 0.25;
    var frameStart = sim.timeFed;
    var frameEnd = frameStart + dt;
    sim.timeFed = frameEnd;
    var frameDx = sim.pendingMouseX;
    var frameDy = sim.pendingMouseY;
    sim.pendingMouseX = 0;
    sim.pendingMouseY = 0;

    var n = 0;
    var pos = frameStart;
    var guard = 0;
    while (pos < frameEnd - 1e-12 && guard++ < 4096) {
      var tickEnd = (sim.tickCount + 1) * TICK_DT;
      var segEnd = Math.min(frameEnd, tickEnd);
      var segDt = segEnd - pos;
      if (segDt > 0) {
        // Mouse from this frame for this slice, proportional to its duration.
        sim.partialMouseX += frameDx * (segDt / dt);
        sim.partialMouseY += frameDy * (segDt / dt);
        pos = segEnd;
      } else {
        pos = tickEnd;
      }
      if (pos >= tickEnd - 1e-12) {
        if (n === 0) sim.prevSnapshot = snapshot(sim.player);
        if (sim.partialMouseX !== 0 || sim.partialMouseY !== 0) {
          applyLook(sim, sim.partialMouseX, sim.partialMouseY);
        }
        sim.partialMouseX = 0;
        sim.partialMouseY = 0;
        var tickCmd = cmd;
        if (sim.autoHop && !cmd.jump && sim.player.onGround && sim.justLanded) {
          tickCmd = Object.assign({}, cmd, { jump: true });
        }
        var ev = stepPlayer(sim.player, tickCmd, sim.world, TICK_DT);
        sim.justLanded = !!ev.landed;
        sim.tickCount++;
        n++;
        if (sim.onTick) sim.onTick(sim.player, ev, sim.tickCount);
      }
    }
    if (n > 0) sim.snapshot = snapshot(sim.player);
    sim.ticksLastFrame = n;
    return n;
  }

  function teleportPlayer(p, x, y, z, yaw) {
    p.x = x; p.y = y; p.z = z;
    p.vx = 0; p.vy = 0; p.vz = 0;
    if (yaw !== undefined && yaw !== null) p.yaw = yaw;
    p.onGround = false;
    p.landed = false;
    p.jumped = false;
  }

  return {
    TICK_RATE: TICK_RATE,
    TICK_DT: TICK_DT,
    DEFAULTS: DEFAULTS,
    mergeConfig: mergeConfig,
    createPlayer: createPlayer,
    clonePlayer: clonePlayer,
    snapshot: snapshot,
    interpolateSnapshot: interpolateSnapshot,
    horizontalSpeed: horizontalSpeed,
    speed3: speed3,
    wishDirection: wishDirection,
    stepPlayer: stepPlayer,
    theoreticalAirGain: theoreticalAirGain,
    bestAirGain: bestAirGain,
    createSimulation: createSimulation,
    queueMouse: queueMouse,
    stepFrame: stepFrame,
    teleportPlayer: teleportPlayer,
    applyLook: applyLook,
    canStand: canStand
  };
});
