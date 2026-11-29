/*!
 * bhop_ascent - course
 *
 * Deterministic course data for the spiral. Pure data + pure helpers: no DOM,
 * no rendering. Usable from the browser and imported directly by Node tests.
 *
 * The course is one continuous helix. Pads are placed by stepping around a
 * shrinking radius until each new footprint clears the previous one by a stage
 * gap, so every pad is strictly higher than the one before and none of them
 * walls off its neighbour. Stage gaps and rises grow while the pads narrow, so
 * the air-strafe chain is asked for more speed the higher you get.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
    module.exports.COURSE_KEY = api.COURSE_KEY;
    module.exports.STAGES = api.STAGES;
    module.exports.PAD_THICKNESS = api.PAD_THICKNESS;
    module.exports.createCourse = api.createCourse;
    module.exports.analyzeHops = api.analyzeHops;
    module.exports.airtimeForRise = api.airtimeForRise;
    module.exports.checkpointForPad = api.checkpointForPad;
    module.exports.bestStorageKey = api.bestStorageKey;
    module.exports.loadBest = api.loadBest;
    module.exports.saveBest = api.saveBest;
    module.exports.isBetter = api.isBetter;
  }
  if (root && typeof root === 'object') {
    root.BhopMap = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var COURSE_KEY = 'bhop_ascent';
  var PAD_THICKNESS = 28;
  var START_Y = 0;
  var START_ANGLE = -Math.PI / 2;
  var START_RADIUS = 760;
  var START_HALF = 190;
  var FALL_DEPTH = 300;

  // Stage data. `gap` is the clear space between the edge of one pad and the
  // next; the step around the helix is solved so neighbouring footprints never
  // overlap and never wall each other off. `rise` is the height gained per pad
  // and `width` the pad side. Every stage opens easier than the one before it
  // ended (a graded run-up, so a checkpoint recovery is survivable) and ramps
  // to its own ceiling.
  //
  // Gaps are kept under the ballistic reach at ground speed (250 u/s) for the
  // stage's rise, so a clean run-up finishes every hop; the tighter gaps up
  // high reward carrying air-strafe speed into the jump.
  var STAGES = [
    {
      id: 'ignition', name: 'IGNITION', color: [0.16, 0.62, 0.92],
      pads: 8, gapStart: 40, gapEnd: 56, riseStart: 18, riseEnd: 26,
      widthStart: 158, widthEnd: 146, radius: 820, radiusDrift: 3, zigzag: 0, beam: false
    },
    {
      id: 'ascent', name: 'ASCENT', color: [0.28, 0.80, 0.55],
      pads: 8, gapStart: 54, gapEnd: 70, riseStart: 24, riseEnd: 31,
      widthStart: 148, widthEnd: 138, radius: 790, radiusDrift: 2, zigzag: 0, beam: false
    },
    {
      id: 'zigzag', name: 'ZIGZAG', color: [0.96, 0.73, 0.22],
      pads: 8, gapStart: 62, gapEnd: 78, riseStart: 28, riseEnd: 34,
      widthStart: 142, widthEnd: 132, radius: 760, radiusDrift: 1, zigzag: 22, beam: false
    },
    {
      id: 'void', name: 'THE VOID', color: [0.72, 0.45, 0.96],
      pads: 8, gapStart: 70, gapEnd: 84, riseStart: 31, riseEnd: 36,
      widthStart: 136, widthEnd: 126, radius: 732, radiusDrift: 1, zigzag: 0, beam: false
    },
    {
      id: 'needle', name: 'THE NEEDLE', color: [0.95, 0.40, 0.36],
      pads: 8, gapStart: 76, gapEnd: 92, riseStart: 34, riseEnd: 39,
      widthStart: 130, widthEnd: 120, radius: 704, radiusDrift: 1, zigzag: 0, beam: true
    },
    {
      id: 'apex', name: 'APEX', color: [0.98, 0.86, 0.30],
      pads: 8, gapStart: 80, gapEnd: 96, riseStart: 36, riseEnd: 42,
      widthStart: 150, widthEnd: 186, radius: 676, radiusDrift: 1, zigzag: 0, beam: false
    }
  ];

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // Axis-aligned clear distance between two footprints (positive = gap).
  function rectClearance(ax, az, ahx, ahz, bx, bz, bhx, bhz) {
    var gx = Math.abs(ax - bx) - (ahx + bhx);
    var gz = Math.abs(az - bz) - (ahz + bhz);
    return Math.max(gx, gz);
  }

  // Smallest angle step that puts the next pad at least `gap` clear of the
  // previous one. Monotonic in the step, so a short bisection is exact enough.
  function solveStep(angle, radius, prevX, prevZ, prevPad, halfX, halfZ, gap) {
    var lo = 0;
    var hi = 2 * Math.PI;
    if (rectClearance(prevX, prevZ, prevPad.halfX, prevPad.halfZ,
      Math.cos(angle + hi) * radius, Math.sin(angle + hi) * radius, halfX, halfZ) >= gap) {
      return hi;
    }
    for (var i = 0; i < 40; i++) {
      var mid = (lo + hi) * 0.5;
      var nx = Math.cos(angle + mid) * radius;
      var nz = Math.sin(angle + mid) * radius;
      if (rectClearance(prevX, prevZ, prevPad.halfX, prevPad.halfZ, nx, nz, halfX, halfZ) >= gap) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    return hi;
  }

  /**
   * Build the course. Returns:
   *   { key, spawn, pads, checkpoints, boxes, stages, goal, highestY,
   *     fallDepth, killY }
   * pad: { index, stageIndex, stageName, x, y, z, halfX, halfZ, color,
   *        checkpoint, goal, pitch, rise, spawn }
   */
  function createCourse() {
    var pads = [];
    var checkpoints = [];
    var stages = [];
    var angle = START_ANGLE;
    var radius = START_RADIUS;
    var y = START_Y;
    var prevX = Math.cos(angle) * radius;
    var prevZ = Math.sin(angle) * radius;
    var index = 0;

    // Start pad: wide and safe, level with the ground of stage 0.
    pads.push({
      index: 0,
      stageIndex: 0,
      stageName: STAGES[0].name,
      x: prevX,
      y: y,
      z: prevZ,
      halfX: START_HALF,
      halfZ: START_HALF,
      color: STAGES[0].color,
      checkpoint: 0,
      goal: false,
      pitch: 0,
      rise: 0,
      spawn: true
    });
    checkpoints.push(makeCheckpoint(0, pads[0], pads[0], 0));
    index++;

    for (var s = 0; s < STAGES.length; s++) {
      var stage = STAGES[s];
      var stageFirst = pads.length;
      stages.push({
        index: s,
        id: stage.id,
        name: stage.name,
        color: stage.color,
        firstPad: s === 0 ? 0 : stageFirst,
        lastPad: -1
      });
      if (s === 0) {
        pads[0].stageName = stage.name;
        pads[0].color = stage.color;
      }

      for (var p = 0; p < stage.pads; p++) {
        var t = stage.pads <= 1 ? 1 : p / (stage.pads - 1);
        var gap = lerp(stage.gapStart, stage.gapEnd, t);
        var rise = lerp(stage.riseStart, stage.riseEnd, t);
        var width = lerp(stage.widthStart, stage.widthEnd, t);
        var zig = stage.zigzag ? (p % 2 === 0 ? stage.zigzag : -stage.zigzag) : 0;
        radius = stage.radius + zig - stage.radiusDrift * p;

        var prevPad = pads[pads.length - 1];
        var halfX, halfZ, longHalf = 0;
        if (stage.beam) {
          // Beams run long along the helix tangent (the direction of travel),
          // so the landing is forgiving along the line of the hop; they stay
          // narrow across it, which is the point of the needle section.
          longHalf = Math.max(120, width * 0.9);
          var tx = -Math.sin(angle);
          var tz = Math.cos(angle);
          if (Math.abs(tx) >= Math.abs(tz)) { halfX = longHalf; halfZ = 60; }
          else { halfX = 60; halfZ = longHalf; }
        } else {
          halfX = width / 2;
          halfZ = width / 2;
        }

        // Step around the helix until the new footprint clears the previous
        // one by `gap`.
        var step = solveStep(angle, radius, prevX, prevZ, prevPad, halfX, halfZ, gap);
        angle += step;
        var cx = Math.cos(angle) * radius;
        var cz = Math.sin(angle) * radius;
        y += rise;

        var chord = Math.sqrt((cx - prevX) * (cx - prevX) + (cz - prevZ) * (cz - prevZ));

        var isLastStagePad = s === STAGES.length - 1 && p === stage.pads - 1;
        pads.push({
          index: index,
          stageIndex: s,
          stageName: stage.name,
          x: cx,
          y: y,
          z: cz,
          halfX: halfX,
          halfZ: halfZ,
          color: stage.color,
          checkpoint: -1,
          goal: isLastStagePad,
          pitch: chord,
          rise: rise
        });
        index++;
        prevX = cx;
        prevZ = cz;
      }

      stages[s].lastPad = pads.length - 1;
      if (s > 0) {
        pads[stageFirst].checkpoint = checkpoints.length;
        checkpoints.push(makeCheckpoint(
          checkpoints.length,
          pads[stageFirst],
          pads[stageFirst + 1] || pads[stageFirst],
          pads[stageFirst].index
        ));
      }
    }

    var boxes = [];
    for (var i = 0; i < pads.length; i++) {
      boxes.push({
        min: { x: pads[i].x - pads[i].halfX, y: pads[i].y - PAD_THICKNESS, z: pads[i].z - pads[i].halfZ },
        max: { x: pads[i].x + pads[i].halfX, y: pads[i].y, z: pads[i].z + pads[i].halfZ },
        padIndex: i
      });
    }

    var goalPad = pads[pads.length - 1];
    var spawnPad = pads[0];
    var spawnYaw = Math.atan2(pads[1].x - spawnPad.x, pads[1].z - spawnPad.z);
    var spawn = { x: spawnPad.x, y: spawnPad.y + 0.01, z: spawnPad.z, yaw: spawnYaw };
    checkpoints[0].yaw = spawnYaw;

    return {
      key: COURSE_KEY,
      spawn: spawn,
      pads: pads,
      checkpoints: checkpoints,
      boxes: boxes,
      stages: stages,
      goal: { x: goalPad.x, y: goalPad.y, z: goalPad.z, padIndex: goalPad.index },
      highestY: goalPad.y,
      fallDepth: FALL_DEPTH,
      killY: -500
    };
  }

  function makeCheckpoint(id, fromPad, facingPad, padIndex) {
    var yaw = Math.atan2(facingPad.x - fromPad.x, facingPad.z - fromPad.z);
    return {
      id: id,
      padIndex: padIndex,
      x: fromPad.x,
      y: fromPad.y + 0.01,
      z: fromPad.z,
      yaw: yaw,
      stageIndex: fromPad.stageIndex,
      stageName: fromPad.stageName
    };
  }

  function checkpointForPad(course, padIndex) {
    var best = course.checkpoints[0];
    for (var i = 0; i < course.checkpoints.length; i++) {
      if (course.checkpoints[i].padIndex <= padIndex) best = course.checkpoints[i];
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Hop analysis: for each pad-to-pad hop, work out the rise and the speed it
  // needs. Uses the same gravity and jump numbers as the physics module, passed
  // in so the map stays decoupled from the physics implementation.
  // ---------------------------------------------------------------------------
  function airtimeForRise(rise, gravity, jumpVelocity) {
    var disc = jumpVelocity * jumpVelocity - 2 * gravity * rise;
    if (disc < 0) return NaN;
    return (jumpVelocity + Math.sqrt(disc)) / gravity;
  }

  function analyzeHops(course, opts) {
    opts = opts || {};
    var gravity = opts.gravity === undefined ? 800 : opts.gravity;
    var jumpVelocity = opts.jumpVelocity === undefined ? 301.993 : opts.jumpVelocity;
    var playerHalfWidth = opts.playerHalfWidth === undefined ? 16 : opts.playerHalfWidth;
    var apex = (jumpVelocity * jumpVelocity) / (2 * gravity);
    var lastPad = course.pads[course.pads.length - 1].y;
    var hops = [];
    for (var i = 1; i < course.pads.length; i++) {
      var a = course.pads[i - 1];
      var b = course.pads[i];
      var rise = b.y - a.y;
      var dx = b.x - a.x;
      var dz = b.z - a.z;
      var pitch = Math.sqrt(dx * dx + dz * dz);
      var airtime = airtimeForRise(rise, gravity, jumpVelocity);
      // required speed = centre-to-centre pitch / airtime (landing at centre)
      var requiredSpeed = airtime > 0 ? pitch / airtime : Infinity;
      // The widest landing window along the travel direction, and the hull that
      // must fit on the target pad.
      var dirX = pitch > 0 ? dx / pitch : 0;
      var dirZ = pitch > 0 ? dz / pitch : 0;
      var halfAlong = Math.min(
        Math.abs(dirX) * b.halfX + Math.abs(dirZ) * b.halfZ,
        Math.max(b.halfX, b.halfZ)
      );
      var landingWindow = 2 * halfAlong;
      hops.push({
        fromPad: a.index,
        toPad: b.index,
        stageIndex: b.stageIndex,
        stageName: b.stageName,
        rise: rise,
        pitch: pitch,
        airtime: airtime,
        requiredSpeed: requiredSpeed,
        landingWindow: landingWindow,
        reachesRise: rise < apex - 4,
        fitsHull: Math.min(b.halfX, b.halfZ) * 2 >= playerHalfWidth * 2 + 8,
        heightAtEnd: b.y
      });
    }
    return {
      hops: hops,
      apex: apex,
      maxRise: Math.max.apply(null, hops.map(function (h) { return h.rise; })),
      maxRequiredSpeed: Math.max.apply(null, hops.map(function (h) { return h.requiredSpeed; })),
      highestY: lastPad,
      climb: lastPad - course.pads[0].y
    };
  }

  // ---------------------------------------------------------------------------
  // Best-time storage (injectable so tests can run in Node).
  // ---------------------------------------------------------------------------
  function bestStorageKey(courseKey) {
    return 'bhop.best.' + (courseKey || COURSE_KEY);
  }

  function loadBest(storage, courseKey) {
    if (!storage) return null;
    try {
      var raw = storage.getItem(bestStorageKey(courseKey));
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.timeMs !== 'number' || !isFinite(parsed.timeMs) || parsed.timeMs < 0) return null;
      return {
        timeMs: parsed.timeMs,
        topSpeed: typeof parsed.topSpeed === 'number' && isFinite(parsed.topSpeed) ? parsed.topSpeed : 0,
        finishedAt: typeof parsed.finishedAt === 'string' ? parsed.finishedAt : null
      };
    } catch (err) {
      return null;
    }
  }

  function saveBest(storage, courseKey, record) {
    if (!storage || !record || typeof record.timeMs !== 'number' || !isFinite(record.timeMs) || record.timeMs < 0) return false;
    try {
      storage.setItem(bestStorageKey(courseKey), JSON.stringify({
        timeMs: Math.round(record.timeMs),
        topSpeed: record.topSpeed ? Math.round(record.topSpeed * 100) / 100 : 0,
        finishedAt: record.finishedAt || null
      }));
      return true;
    } catch (err) {
      return false;
    }
  }

  function isBetter(record, best) {
    if (!record || typeof record.timeMs !== 'number' || !isFinite(record.timeMs)) return false;
    if (!best) return true;
    return record.timeMs < best.timeMs;
  }

  return {
    COURSE_KEY: COURSE_KEY,
    STAGES: STAGES,
    PAD_THICKNESS: PAD_THICKNESS,
    createCourse: createCourse,
    analyzeHops: analyzeHops,
    airtimeForRise: airtimeForRise,
    checkpointForPad: checkpointForPad,
    bestStorageKey: bestStorageKey,
    loadBest: loadBest,
    saveBest: saveBest,
    isBetter: isBetter
  };
});
