/**
 * bhop_ascent - game
 *
 * The DOM/glue layer: canvas, pointer lock, keyboard, the HUD, run state
 * (timing, checkpoints, bests) and the fixed-tick frame loop. All movement
 * maths lives in physics.js; this file only feeds input in and draws out.
 */
(function (root) {
  'use strict';

  var P = root.BhopPhysics;
  var M = root.BhopMap;
  var R = root.BhopRender;
  var A = root.BhopAudio;

  if (!P || !M) {
    // eslint-disable-next-line no-console
    console.error('bhop: physics or map module missing');
    return;
  }

  var SENS = 0.0022;

  function fmtTime(ms) {
    if (ms == null || !isFinite(ms)) return '--:--.---';
    var total = Math.max(0, ms) / 1000;
    var m = Math.floor(total / 60);
    var s = Math.floor(total % 60);
    var mil = Math.floor((total - Math.floor(total)) * 1000);
    return pad2(m) + ':' + pad2(s) + '.' + pad3(mil);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function pad3(n) { return (n < 100 ? (n < 10 ? '00' : '0') : '') + n; }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function createGame() {
    var canvas = document.getElementById('game');
    var hudSpeed = document.getElementById('hud-speed');
    var hudTime = document.getElementById('hud-time');
    var hudSync = document.getElementById('hud-sync');
    var hudSyncFill = document.getElementById('hud-sync-fill');
    var hudStage = document.getElementById('hud-stage');
    var hudBest = document.getElementById('hud-best');
    var hudAuto = document.getElementById('hud-auto');
    var hudMute = document.getElementById('hud-mute');
    var overlay = document.getElementById('overlay');
    var overlayTitle = document.getElementById('overlay-title');
    var overlayBody = document.getElementById('overlay-body');
    var overlayHint = document.getElementById('overlay-hint');
    var toast = document.getElementById('toast');

    var course = M.createCourse();
    var audio = A ? A.createAudio() : null;

    var storage = safeStorage();
    var best = M.loadBest(storage, course.key);

    var cfg = P.mergeConfig();
    var player = P.createPlayer({
      x: course.spawn.x, y: course.spawn.y, z: course.spawn.z,
      yaw: course.spawn.yaw, config: cfg
    });
    var world = { boxes: course.boxes };
    var sim = null;
    var renderer = null;

    var state = {
      running: false,
      paused: true,
      finished: false,
      autoHop: true,
      elapsedMs: 0,
      runTicks: 0,
      topSpeed: 0,
      respawns: 0,
      checkpointId: 0,
      stageIndex: 0,
      padReached: 0,
      // strafe-sync: sum of actual air gains over the theoretical over last N ticks
      gainWindow: [],
      syncWindow: 240,
      syncValue: 0,
      fallRespawnPending: false
    };

    // -----------------------------------------------------------------------
    // Input
    // -----------------------------------------------------------------------
    var keys = Object.create(null);
    var pendingMouseX = 0;
    var pendingMouseY = 0;
    var jumpQueuedTicks = 0; // mouse wheel / left click inject a jump for a tick
    var pointerLocked = false;

    function onKeyDown(e) {
      var k = e.code || e.key;
      if (k === 'Tab') e.preventDefault();
      if (keys[k]) return; // ignore auto-repeat for one-shots
      keys[k] = true;
      switch (k) {
        case 'KeyR': restartRun(); break;
        case 'KeyQ': respawnAtCheckpoint(true); break;
        case 'KeyC': case 'ControlLeft': case 'ControlRight': break;
        case 'KeyM': toggleMute(); break;
        case 'F1': e.preventDefault(); toggleAutoHop(); break;
        case 'Escape': if (!pointerLocked) pauseGame(); break;
        case 'Space': requestJump(); e.preventDefault(); break;
        default: break;
      }
      if (state.paused && state.running && !state.finished &&
          (k === 'KeyW' || k === 'KeyA' || k === 'KeyS' || k === 'KeyD' ||
           k === 'Space' || k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight')) {
        resumeGame();
      }
      if (state.running && !pointerLocked) requestPointerLock();
    }

    function onKeyUp(e) {
      var k = e.code || e.key;
      keys[k] = false;
    }

    function onMouseMove(e) {
      if (!pointerLocked || !state.running) return;
      pendingMouseX += e.movementX || 0;
      pendingMouseY += e.movementY || 0;
    }

    function onMouseDown(e) {
      if (!state.running) return;
      if (!pointerLocked) { requestPointerLock(); return; }
      if (e.button === 0) requestJump();
    }

    function onWheel(e) {
      if (!state.running || !pointerLocked) return;
      e.preventDefault();
      if (e.deltaY < 0) requestJump();
    }

    function requestJump() {
      jumpQueuedTicks = Math.max(jumpQueuedTicks, 2);
      if (state.running && !pointerLocked) requestPointerLock();
    }

    function requestPointerLock() {
      if (canvas.requestPointerLock) {
        try { canvas.requestPointerLock(); } catch (err) { /* ignore */ }
      }
    }

    function onPointerLockChange() {
      pointerLocked = document.pointerLockElement === canvas;
      if (!pointerLocked && state.running && !state.finished) {
        state.paused = true;
        showOverlay('PAUSED', 'Click to lock the mouse and keep climbing.',
          'The clock is paused while you are away.');
      }
    }

    function buildCommand() {
      var cmd = {
        forward: !!(keys.KeyW || keys.ArrowUp),
        back: !!(keys.KeyS || keys.ArrowDown),
        left: !!(keys.KeyA || keys.ArrowLeft),
        right: !!(keys.KeyD || keys.ArrowRight),
        duck: !!(keys.KeyC || keys.ControlLeft || keys.ControlRight),
        jump: false
      };
      if (jumpQueuedTicks > 0) { cmd.jump = true; jumpQueuedTicks--; }
      if (keys.Space) cmd.jump = true;
      return cmd;
    }

    // -----------------------------------------------------------------------
    // Run lifecycle
    // -----------------------------------------------------------------------
    function makePlayerAtCheckpoint(cp) {
      return P.createPlayer({
        x: cp.x, y: cp.y, z: cp.z, yaw: cp.yaw, config: cfg
      });
    }

    function startRun() {
      var cp = course.checkpoints[0];
      player = makePlayerAtCheckpoint(cp);
      sim = P.createSimulation(player, world, {
        autoHop: state.autoHop,
        mouseSensitivity: SENS,
        onTick: onTick
      });
      state.running = true;
      state.paused = false;
      state.finished = false;
      state.elapsedMs = 0;
      state.runTicks = 0;
      state.topSpeed = 0;
      state.respawns = 0;
      state.checkpointId = 0;
      state.stageIndex = 0;
      state.padReached = 0;
      state.gainWindow = [];
      state.syncValue = 0;
      pendingMouseX = 0;
      pendingMouseY = 0;
      jumpQueuedTicks = 0;
      hideOverlay();
      if (audio) { audio.resume(); }
      requestPointerLock();
    }

    function restartRun() {
      if (!state.running) { startRun(); return; }
      startRun();
      showToast('Run restarted');
    }

    function pauseGame() {
      if (!state.running || state.finished) return;
      state.paused = true;
      showOverlay('PAUSED', 'Tick-tock suspended.',
        'Click anywhere or press any movement key to resume.');
    }

    function resumeGame() {
      if (!state.running || state.finished) return;
      state.paused = false;
      hideOverlay();
      requestPointerLock();
      if (audio) audio.resume();
    }

    function respawnAtCheckpoint(manual) {
      if (!state.running || state.finished) return;
      var cp = course.checkpoints[state.checkpointId] || course.checkpoints[0];
      player = makePlayerAtCheckpoint(cp);
      sim = P.createSimulation(player, world, {
        autoHop: state.autoHop,
        mouseSensitivity: SENS,
        onTick: onTick
      });
      pendingMouseX = 0;
      pendingMouseY = 0;
      state.gainWindow = [];
      state.fallRespawnPending = false;
      if (manual) showToast('Back to checkpoint');
    }

    function finishRun() {
      if (state.finished) return;
      state.finished = true;
      state.paused = false;
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      if (audio) audio.finish();
      var record = {
        timeMs: state.elapsedMs,
        topSpeed: state.topSpeed,
        finishedAt: new Date().toISOString()
      };
      var isBest = M.isBetter(record, best);
      if (isBest) {
        M.saveBest(storage, course.key, record);
        best = M.loadBest(storage, course.key);
      }
      showOverlay(
        isBest ? 'NEW BEST' : 'SUMMIT',
        'Time ' + fmtTime(record.timeMs) + ' · Top speed ' + Math.round(record.topSpeed) + ' u/s',
        (isBest ? 'Saved to this browser. ' : 'Best ' + fmtTime(best ? best.timeMs : 0) + '. ') +
        'Press R to run it again.'
      );
      if (isBest) showToast('New best time saved');
    }

    function toggleAutoHop() {
      state.autoHop = !state.autoHop;
      if (sim) sim.autoHop = state.autoHop;
      updateHud();
      showToast('Auto-hop ' + (state.autoHop ? 'ON' : 'OFF'));
    }

    function toggleMute() {
      if (!audio) return;
      var m = audio.toggleMute();
      updateHud();
      showToast(m ? 'Muted' : 'Sound on');
    }

    // -----------------------------------------------------------------------
    // Per-tick bookkeeping (timing, checkpoints, sync, stage, fall)
    // -----------------------------------------------------------------------
    function onTick(p, ev, tickIndex) {
      if (state.finished) return;
      state.runTicks++;
      state.elapsedMs = (state.runTicks / P.TICK_RATE) * 1000;
      var spd = P.horizontalSpeed(p);
      if (spd > state.topSpeed) state.topSpeed = spd;

      // strafe sync: only ticks where the player actually pushed a strafe key
      // in the air count. Ratio of realised gain to that tick's best-possible
      // gain, smoothed over the last few hundred ticks.
      if (!p.onGround && ev.acceleratedInAir && ev.theoreticalAirGain > 1e-6) {
        var ratio = clamp(ev.airGain / ev.theoreticalAirGain, 0, 1);
        state.gainWindow.push(ratio);
        if (state.gainWindow.length > state.syncWindow) state.gainWindow.shift();
      }

      if (ev.jumped && audio) audio.jump();
      if (ev.landed && audio) audio.land();

      // finish is evaluated from the movement loop itself: the goal pad is the
      // last surface, so any landing on it ends the run. Checkpoints are only
      // promoted from pads the player actually settles on.
      if (ev.landed) {
        var pad = padUnderPlayer(p);
        if (pad) {
          if (pad.index > state.padReached) state.padReached = pad.index;
          if (pad.stageIndex > state.stageIndex) state.stageIndex = pad.stageIndex;
          if (pad.checkpoint >= 0 && pad.checkpoint > state.checkpointId) {
            state.checkpointId = pad.checkpoint;
            if (audio) audio.checkpoint();
            showToast('Checkpoint: ' + (course.stages[pad.stageIndex] || {}).name);
          }
          if (pad.goal) finishRun();
        }
      }

      // fall handling: below the last checkpoint by a long way. Defer the
      // teleport until the frame loop finishes draining ticks, so we never
      // mutate the body in the middle of a tick.
      var cp = course.checkpoints[state.checkpointId];
      if (p.y < cp.y - course.fallDepth || p.y < course.killY) {
        if (!state.fallRespawnPending) {
          state.respawns++;
          state.fallRespawnPending = true;
        }
      }
    }

    function padUnderPlayer(p) {
      var half = cfg.playerHalfWidth;
      for (var i = 0; i < course.pads.length; i++) {
        var pad = course.pads[i];
        if (Math.abs(p.y - pad.y) < 1.5 &&
            p.x + half > pad.x - pad.halfX && p.x - half < pad.x + pad.halfX &&
            p.z + half > pad.z - pad.halfZ && p.z - half < pad.z + pad.halfZ) {
          return pad;
        }
      }
      return null;
    }

    // -----------------------------------------------------------------------
    // HUD + overlay helpers
    // -----------------------------------------------------------------------
    function updateHud() {
      var spd = state.running ? P.horizontalSpeed(player) : 0;
      hudSpeed.textContent = Math.round(spd).toString();
      hudTime.textContent = fmtTime(state.elapsedMs);
      var total = 0, n = state.gainWindow.length;
      for (var i = 0; i < n; i++) total += state.gainWindow[i];
      state.syncValue = n > 0 ? total / n : 0;
      var pct = Math.round(state.syncValue * 100);
      hudSync.textContent = pct + '%';
      hudSyncFill.style.width = clamp(pct, 0, 100) + '%';
      hudSyncFill.style.background = syncColor(state.syncValue);
      var stageName = (course.stages[state.stageIndex] || course.stages[0]).name;
      hudStage.textContent = stageName + ' · pad ' + state.padReached + '/' + (course.pads.length - 1);
      hudBest.textContent = best ? fmtTime(best.timeMs) : '--:--.---';
      hudAuto.textContent = 'Auto-hop: ' + (state.autoHop ? 'ON' : 'OFF');
      hudAuto.classList.toggle('on', state.autoHop);
      hudMute.textContent = audio && audio.isMuted() ? 'Muted' : 'Sound';
      hudMute.classList.toggle('on', audio && audio.isMuted());
    }

    function syncColor(v) {
      if (v >= 0.85) return 'linear-gradient(90deg,#22c55e,#4ade80)';
      if (v >= 0.6) return 'linear-gradient(90deg,#eab308,#facc15)';
      return 'linear-gradient(90deg,#ef4444,#f97316)';
    }

    function showOverlay(title, body, hint) {
      overlayTitle.textContent = title;
      overlayBody.innerHTML = body;
      overlayHint.textContent = hint || '';
      overlay.classList.add('visible');
    }

    function hideOverlay() {
      overlay.classList.remove('visible');
    }

    var toastTimer = 0;
    function showToast(msg) {
      toast.textContent = msg;
      toast.classList.add('visible');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toast.classList.remove('visible'); }, 1400);
    }

    // -----------------------------------------------------------------------
    // Camera + frame loop
    // -----------------------------------------------------------------------
    var FOV = (74 * Math.PI) / 180;

    function cameraFromSnapshot(s, distance) {
      var eyeY = s.y + s.eyeHeight;
      // forward = (sin yaw, cos yaw) matches physics; pitch tilts it
      var cp = Math.cos(s.pitch), sp = Math.sin(s.pitch);
      var fx = Math.sin(s.yaw) * cp;
      var fy = sp;
      var fz = Math.cos(s.yaw) * cp;
      var back = distance || 0;
      return {
        x: s.x - fx * back,
        y: eyeY - fy * back + 6,
        z: s.z - fz * back,
        fx: fx, fy: fy, fz: fz,
        yaw: s.yaw,
        distanceToCourse: 0
      };
    }

    var lastFrame = 0;

    function frame(now) {
      var dt = lastFrame ? (now - lastFrame) / 1000 : 0;
      lastFrame = now;
      if (dt > 0.25) dt = 0.25;

      if (renderer) {
        var s;
        if (state.running && sim) {
          if (!state.paused && !state.finished) {
            P.queueMouse(sim, pendingMouseX, pendingMouseY);
            pendingMouseX = 0;
            pendingMouseY = 0;
            var cmd = buildCommand();
            P.stepFrame(sim, dt, cmd);
            if (state.fallRespawnPending) {
              state.fallRespawnPending = false;
              respawnAtCheckpoint(false);
              if (audio) audio.land();
            }
          }
          var alpha = sim.accumulator / P.TICK_DT;
          s = P.interpolateSnapshot(sim.prevSnapshot, sim.snapshot, clamp(alpha, 0, 1));
        } else {
          s = P.snapshot(player);
        }
        var cam = cameraFromSnapshot(s);
        var target = [cam.x + cam.fx * 100, cam.y + cam.fy * 100, cam.z + cam.fz * 100];
        var view = R.mat4LookAt([cam.x, cam.y, cam.z], target, [0, 1, 0]);
        var proj = R.mat4Perspective(FOV, canvas.clientWidth / Math.max(1, canvas.clientHeight), 4, 8000);
        cam.distanceToCourse = Math.abs(cam.y - s.y);
        renderer.draw(cam, view, proj);
      }

      if (state.running && !state.paused && !state.finished) {
        updateHud();
      }
      requestAnimationFrame(frame);
    }

    // -----------------------------------------------------------------------
    // Boot
    // -----------------------------------------------------------------------
    function init() {
      renderer = R ? R.createRenderer(canvas, course) : null;
      if (!renderer) {
        showOverlay('WebGL unavailable', 'This browser could not create a WebGL context.',
          'Try a recent Chrome, Edge or Firefox with hardware acceleration on.');
      }

      // Seed a static preview player for the menu backdrop
      sim = P.createSimulation(player, world, { autoHop: state.autoHop, mouseSensitivity: SENS, onTick: onTick });

      document.addEventListener('keydown', onKeyDown);
      document.addEventListener('keyup', onKeyUp);
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mousedown', onMouseDown);
      document.addEventListener('wheel', onWheel, { passive: false });
      document.addEventListener('pointerlockchange', onPointerLockChange);
      window.addEventListener('blur', function () {
        for (var k in keys) keys[k] = false;
        if (state.running && !state.finished) pauseGame();
      });
      overlay.addEventListener('click', function () {
        if (state.finished) { startRun(); }
        else if (state.running) { resumeGame(); }
        else { startRun(); }
      });
      canvas.addEventListener('click', function () {
        if (!state.running) startRun();
        else if (!pointerLocked) requestPointerLock();
      });

      showOverlay(
        'BHOP ASCENT',
        'A six-stage spiral. Hold <b>W</b> to run, <b>Space</b> / <b>wheel</b> / <b>LMB</b> to hop, ' +
        '<b>A</b>/<b>D</b> + mouse to air-strafe. <b>F1</b> auto-hop · <b>M</b> mute · <b>R</b> restart · <b>Q</b> checkpoint.',
        'Best: ' + (best ? fmtTime(best.timeMs) : 'no time yet') + ' — click to start'
      );

      updateHud();
      requestAnimationFrame(function (t) { lastFrame = 0; frame(t); });
    }

    init();
  }

  function safeStorage() {
    try {
      var s = root.localStorage;
      var probe = '__bhop_probe__';
      s.setItem(probe, '1');
      s.removeItem(probe);
      return s;
    } catch (err) {
      return null;
    }
  }

  root.BhopGame = { createGame: createGame };
})(typeof globalThis !== 'undefined' ? globalThis : this);
