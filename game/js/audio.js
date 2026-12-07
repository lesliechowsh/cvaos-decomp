/*
 * audio.js — fully procedural WebAudio for the playable demo.
 *
 * No samples, no imports, no DOM: every sound is a short synthesis graph built
 * from oscillators, filtered noise and gain envelopes. The ambience bed is a
 * brown-noise rumble plus a slow sub drone, transposed slightly per area.
 *
 * Browser autoplay policy: the AudioContext is only created lazily (normally
 * from resume(), which the integration calls inside a key/pointer gesture).
 * If a sound is requested before the context is running it is dropped rather
 * than queued, so nothing fires late in a burst when the context unlocks.
 */

const MASTER_VOLUME = 0.62;

/* Engine event names map onto the public sound names, so main.js can feed
 * events through without a translation table of its own. */
const SOUND_ALIASES = Object.freeze({
  attack: 'sword',
  kill: 'hit',
  enemyHit: 'hit',
  playerHurt: 'hurt',
  playerDeath: 'death',
  roomChange: 'door',
  respawn: 'select',
});

/* A minor-ish spread of offsets. Each area gets a slightly different pitch. */
const AREA_SEMITONES = Object.freeze([0, 2, -2, 3, -5, 5, -7, 7, -3, 4, -10, 10]);

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export function createAudio() {
  let context = null;
  let masterGain = null;
  let noiseBuffer = null;
  let brownBuffer = null;
  let ambience = null;
  let ambienceArea = null;
  let muted = false;
  let disabled = false;
  const lastPlayed = new Map();

  /* ------------------------------------------------------------------ */
  /* Context / plumbing.                                                  */
  /* ------------------------------------------------------------------ */

  function ensureContext() {
    if (context) return context;
    if (disabled) return null;
    const Ctor = typeof globalThis !== 'undefined'
      ? (globalThis.AudioContext || globalThis.webkitAudioContext)
      : null;
    if (!Ctor) {
      disabled = true;
      return null;
    }
    try {
      try {
        context = new Ctor({ latencyHint: 'interactive' });
      } catch {
        // Some older engines reject constructor options.
        context = new Ctor();
      }
      masterGain = context.createGain();
      masterGain.gain.value = muted ? 0 : MASTER_VOLUME;
      // A soft limiter keeps stacked hits from clipping.
      if (typeof context.createDynamicsCompressor === 'function') {
        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -16;
        limiter.knee.value = 24;
        limiter.ratio.value = 5;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.25;
        masterGain.connect(limiter);
        limiter.connect(context.destination);
      } else {
        masterGain.connect(context.destination);
      }
    } catch {
      disabled = true;
      context = null;
      masterGain = null;
      return null;
    }
    if (ambienceArea !== null) {
      try {
        startAmbience(ambienceArea);
      } catch {
        // Ambience is decorative; never let it break the game.
      }
    }
    return context;
  }

  function connectOut(node, pan = 0) {
    if (!masterGain) return;
    if (pan && typeof context.createStereoPanner === 'function') {
      const panner = context.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      node.connect(panner);
      panner.connect(masterGain);
      return;
    }
    node.connect(masterGain);
  }

  function bufferFor(kind) {
    if (!context) return null;
    const rate = context.sampleRate || 44100;
    if (kind === 'brown') {
      if (!brownBuffer) {
        const length = Math.max(1, Math.floor(rate * 4));
        brownBuffer = context.createBuffer(1, length, rate);
        const data = brownBuffer.getChannelData(0);
        let last = 0;
        for (let i = 0; i < length; i += 1) {
          const white = Math.random() * 2 - 1;
          last = (last + 0.02 * white) / 1.02;
          data[i] = clamp(last * 3.2, -1, 1);
        }
      }
      return brownBuffer;
    }
    if (!noiseBuffer) {
      const length = Math.max(1, Math.floor(rate * 2));
      noiseBuffer = context.createBuffer(1, length, rate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    return noiseBuffer;
  }

  function sweep(param, time, from, to, duration) {
    const start = Math.max(20, Number(from) || 20);
    const end = Math.max(20, Number(to) || start);
    param.cancelScheduledValues(time);
    param.setValueAtTime(start, time);
    if (end !== start) param.exponentialRampToValueAtTime(end, time + Math.max(0.01, duration));
  }

  function envelope(gainNode, time, peak, attack, duration) {
    const param = gainNode.gain;
    const level = Math.max(0.0002, Number(peak) || 0.0002);
    const rise = clamp(Number(attack) || 0.004, 0.002, duration * 0.8);
    param.cancelScheduledValues(time);
    param.setValueAtTime(0.0001, time);
    param.exponentialRampToValueAtTime(level, time + rise);
    param.exponentialRampToValueAtTime(0.0001, time + Math.max(duration, rise + 0.02));
  }

  function tone({
    time, type = 'sine', from, to = from, duration = 0.2, peak = 0.1,
    attack = 0.005, pan = 0, filterFreq = 0, filterQ = 0.7,
  }) {
    const oscillator = context.createOscillator();
    oscillator.type = type;
    sweep(oscillator.frequency, time, from, to, duration);
    const gain = context.createGain();
    envelope(gain, time, peak, attack, duration);
    if (filterFreq) {
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = filterFreq;
      filter.Q.value = filterQ;
      oscillator.connect(filter);
      filter.connect(gain);
    } else {
      oscillator.connect(gain);
    }
    connectOut(gain, pan);
    oscillator.start(time);
    oscillator.stop(time + duration + 0.04);
  }

  function noiseBurst({
    time, duration = 0.2, peak = 0.15, attack = 0.004,
    type = 'bandpass', from = 1200, to = 400, q = 1, pan = 0,
  }) {
    const source = context.createBufferSource();
    source.buffer = bufferFor('white');
    if (!source.buffer) return;
    source.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.Q.value = clamp(q, 0.0001, 30);
    sweep(filter.frequency, time, from, to, duration);
    const gain = context.createGain();
    envelope(gain, time, peak, attack, duration);
    source.connect(filter);
    filter.connect(gain);
    connectOut(gain, pan);
    // Random start offset into the looping buffer varies successive hits.
    source.start(time, Math.random() * 1.5);
    source.stop(time + duration + 0.04);
  }

  /* ------------------------------------------------------------------ */
  /* Sound design.                                                        */
  /* ------------------------------------------------------------------ */

  const synths = {
    sword(time) {
      noiseBurst({
        time, duration: 0.17, peak: 0.22, attack: 0.004,
        type: 'bandpass', from: 1900, to: 360, q: 1.15, pan: 0.06,
      });
      tone({
        time, type: 'triangle', from: 540, to: 170, duration: 0.15,
        peak: 0.05, attack: 0.004,
      });
    },

    hit(time) {
      tone({ time, type: 'sine', from: 168, to: 54, duration: 0.17, peak: 0.28, attack: 0.003 });
      tone({ time, type: 'square', from: 96, to: 48, duration: 0.09, peak: 0.05, attack: 0.002, filterFreq: 700 });
      noiseBurst({
        time, duration: 0.075, peak: 0.16, attack: 0.002,
        type: 'bandpass', from: 2200, to: 500, q: 0.8,
      });
    },

    jump(time) {
      tone({ time, type: 'triangle', from: 240, to: 620, duration: 0.16, peak: 0.13, attack: 0.006 });
      tone({ time: time + 0.012, type: 'sine', from: 470, to: 930, duration: 0.12, peak: 0.04, attack: 0.004 });
    },

    hurt(time) {
      tone({
        time, type: 'sawtooth', from: 320, to: 88, duration: 0.32,
        peak: 0.11, attack: 0.004, filterFreq: 1200,
      });
      tone({
        time, type: 'sawtooth', from: 327, to: 83, duration: 0.32,
        peak: 0.07, attack: 0.004, filterFreq: 900,
      });
      noiseBurst({
        time, duration: 0.24, peak: 0.09, attack: 0.005,
        type: 'bandpass', from: 950, to: 150, q: 0.75,
      });
    },

    pickup(time) {
      tone({ time, type: 'sine', from: 1318.5, duration: 0.32, peak: 0.075, attack: 0.004 });
      tone({ time: time + 0.07, type: 'sine', from: 1975.5, duration: 0.38, peak: 0.055, attack: 0.004 });
      tone({ time: time + 0.14, type: 'sine', from: 2637, duration: 0.3, peak: 0.03, attack: 0.004 });
    },

    door(time) {
      noiseBurst({
        time, duration: 0.5, peak: 0.08, attack: 0.02,
        type: 'bandpass', from: 330, to: 165, q: 3.4, pan: -0.12,
      });
      tone({ time: time + 0.28, type: 'sine', from: 82, to: 40, duration: 0.36, peak: 0.15, attack: 0.006 });
      noiseBurst({
        time: time + 0.3, duration: 0.09, peak: 0.07, attack: 0.002,
        type: 'lowpass', from: 520, to: 110, q: 0.7,
      });
    },

    death(time) {
      tone({ time, type: 'sine', from: 220, to: 108, duration: 0.85, peak: 0.15, attack: 0.012 });
      tone({ time: time + 0.1, type: 'sine', from: 164.8, to: 81, duration: 0.95, peak: 0.11, attack: 0.012 });
      tone({ time: time + 0.24, type: 'triangle', from: 110, to: 54, duration: 1.05, peak: 0.09, attack: 0.02 });
      noiseBurst({
        time, duration: 1.05, peak: 0.06, attack: 0.03,
        type: 'lowpass', from: 720, to: 65, q: 0.6,
      });
    },

    select(time) {
      tone({ time, type: 'triangle', from: 880, duration: 0.055, peak: 0.05, attack: 0.002 });
      tone({ time: time + 0.06, type: 'triangle', from: 1320, duration: 0.12, peak: 0.045, attack: 0.002 });
    },
  };

  /* ------------------------------------------------------------------ */
  /* Ambience.                                                            */
  /* ------------------------------------------------------------------ */

  function applyAmbienceTone(areaId, time) {
    if (!ambience) return;
    const numeric = Number(areaId);
    const index = Number.isFinite(numeric) && numeric >= 0 ? Math.floor(numeric) % 12 : 0;
    const semitones = AREA_SEMITONES[index] || 0;
    const ratio = Math.pow(2, semitones / 12);
    const drone = 46 * ratio;
    ambience.lowpass.frequency.setTargetAtTime(210 * ratio, time, 0.9);
    ambience.air.frequency.setTargetAtTime(540 * ratio, time, 0.9);
    ambience.droneA.frequency.setTargetAtTime(drone, time, 0.9);
    ambience.droneB.frequency.setTargetAtTime(drone * 1.5, time, 0.9);
  }

  function startAmbience(areaId) {
    if (!context || !masterGain) return;
    const time = context.currentTime;
    if (!ambience) {
      const noise = context.createBufferSource();
      noise.buffer = bufferFor('brown');
      if (!noise.buffer) return;
      noise.loop = true;

      const lowpass = context.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 210;
      lowpass.Q.value = 0.65;
      const lowGain = context.createGain();
      lowGain.gain.value = 0.0001;
      noise.connect(lowpass);
      lowpass.connect(lowGain);
      lowGain.connect(masterGain);

      // A resonant band of filtered noise reads as air moving through stone.
      const air = context.createBiquadFilter();
      air.type = 'bandpass';
      air.frequency.value = 540;
      air.Q.value = 1.6;
      const airGain = context.createGain();
      airGain.gain.value = 0.0001;
      noise.connect(air);
      air.connect(airGain);
      airGain.connect(masterGain);

      const droneGain = context.createGain();
      droneGain.gain.value = 0.0001;
      droneGain.connect(masterGain);
      const droneA = context.createOscillator();
      droneA.type = 'sine';
      droneA.frequency.value = 46;
      const droneB = context.createOscillator();
      droneB.type = 'sine';
      droneB.frequency.value = 69;
      droneB.detune.value = -6;
      droneA.connect(droneGain);
      droneB.connect(droneGain);

      const lfo = context.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.06;
      const lfoGain = context.createGain();
      lfoGain.gain.value = 70;
      lfo.connect(lfoGain);
      lfoGain.connect(lowpass.frequency);

      const breath = context.createOscillator();
      breath.type = 'sine';
      breath.frequency.value = 0.11;
      const breathGain = context.createGain();
      breathGain.gain.value = 0.012;
      breath.connect(breathGain);
      breathGain.connect(droneGain.gain);

      noise.start(time);
      droneA.start(time);
      droneB.start(time);
      lfo.start(time);
      breath.start(time);

      ambience = {
        noise, lowpass, lowGain, air, airGain,
        droneA, droneB, droneGain, lfo, lfoGain, breath, breathGain,
      };
    }
    applyAmbienceTone(areaId, time);
    ambience.lowGain.gain.setTargetAtTime(0.11, time, 1.4);
    ambience.airGain.gain.setTargetAtTime(0.018, time, 1.7);
    ambience.droneGain.gain.setTargetAtTime(0.035, time, 1.8);
  }

  function setAmbience(areaId) {
    ambienceArea = areaId === null || areaId === undefined || areaId === false ? null : areaId;
    const ctx = ensureContext();
    if (!ctx) return;
    if (ambienceArea === null) {
      if (ambience) {
        const time = ctx.currentTime;
        ambience.lowGain.gain.setTargetAtTime(0.0001, time, 0.8);
        ambience.airGain.gain.setTargetAtTime(0.0001, time, 0.8);
        ambience.droneGain.gain.setTargetAtTime(0.0001, time, 0.8);
      }
      return;
    }
    try {
      startAmbience(ambienceArea);
    } catch {
      // Keep the game running even if a node fails to build.
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public controls.                                                     */
  /* ------------------------------------------------------------------ */

  function setMuted(next) {
    muted = Boolean(next);
    if (context && masterGain) {
      const time = context.currentTime;
      try {
        masterGain.gain.cancelScheduledValues(time);
        masterGain.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME, time, 0.02);
      } catch {
        masterGain.gain.value = muted ? 0 : MASTER_VOLUME;
      }
    }
  }

  function toggle() {
    setMuted(!muted);
    return muted;
  }

  function resume() {
    const ctx = ensureContext();
    if (!ctx) return Promise.resolve(false);
    if (ctx.state === 'running') return Promise.resolve(true);
    try {
      const result = ctx.resume();
      return Promise.resolve(result).then(() => true, () => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  function play(name) {
    if (muted || disabled) return false;
    const key = typeof name === 'string' ? name : '';
    const soundName = SOUND_ALIASES[key] || key;
    const synth = synths[soundName];
    if (!synth) return false;
    const ctx = ensureContext();
    if (!ctx || !masterGain) return false;
    if (ctx.state !== 'running') {
      // A key press is a gesture; give the context a chance to unlock but do
      // not schedule anything into a suspended timeline.
      try {
        const pending = ctx.resume();
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch {
        // Ignore a rejected resume; the next gesture will retry.
      }
      if (ctx.state !== 'running') return false;
    }
    const now = ctx.currentTime;
    const last = lastPlayed.get(soundName);
    if (last !== undefined && now - last < 0.02) return false;
    lastPlayed.set(soundName, now);
    try {
      synth(now);
      return true;
    } catch {
      return false;
    }
  }

  const api = { play, setAmbience, resume, toggle };
  Object.defineProperty(api, 'muted', {
    enumerable: true,
    configurable: false,
    get() {
      return muted;
    },
    set(value) {
      setMuted(value);
    },
  });
  return api;
}
