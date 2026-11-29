/**
 * bhop_ascent - audio
 *
 * All sound is synthesised on the fly with the Web Audio API: jump, land, a
 * checkpoint chime, a finish fanfare, and a footstep tick. No assets, and it
 * can be muted at any time with M.
 */
(function (root) {
  'use strict';

  function createAudio() {
    var ctx = null;
    var master = null;
    var muted = false;

    function ensure() {
      if (ctx) return true;
      var AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return false;
      try {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.5;
        master.connect(ctx.destination);
      } catch (err) {
        ctx = null;
        return false;
      }
      return true;
    }

    function resume() {
      if (ctx && ctx.state === 'suspended') ctx.resume();
    }

    function tone(freq, start, duration, type, gain, sweepTo) {
      if (!ensure() || muted) return;
      var t0 = ctx.currentTime + (start || 0);
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      if (sweepTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, sweepTo), t0 + duration);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain || 0.25, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      osc.connect(g);
      g.connect(master);
      osc.start(t0);
      osc.stop(t0 + duration + 0.02);
    }

    function noise(duration, gain) {
      if (!ensure() || muted) return;
      var n = Math.floor(ctx.sampleRate * duration);
      var buffer = ctx.createBuffer(1, n, ctx.sampleRate);
      var data = buffer.getChannelData(0);
      for (var i = 0; i < n; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / n);
      }
      var src = ctx.createBufferSource();
      var g = ctx.createGain();
      g.gain.value = gain || 0.15;
      src.buffer = buffer;
      src.connect(g);
      g.connect(master);
      src.start();
    }

    return {
      resume: resume,
      isMuted: function () { return muted; },
      setMuted: function (m) {
        muted = !!m;
        if (master) master.gain.value = muted ? 0 : 0.5;
        return muted;
      },
      toggleMute: function () { return this.setMuted(!muted); },
      jump: function () {
        tone(360, 0, 0.12, 'triangle', 0.16, 540);
      },
      land: function () {
        noise(0.06, 0.09);
      },
      checkpoint: function () {
        tone(523.25, 0, 0.12, 'sine', 0.2);
        tone(783.99, 0.1, 0.18, 'sine', 0.18);
      },
      finish: function () {
        var notes = [523.25, 659.25, 783.99, 1046.5];
        for (var i = 0; i < notes.length; i++) {
          tone(notes[i], i * 0.12, 0.3, 'triangle', 0.22);
        }
      },
      uiTick: function () {
        tone(1400, 0, 0.03, 'square', 0.05);
      }
    };
  }

  var api = { createAudio: createAudio };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.BhopAudio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
