/* =========================================================
 * Lucids · Generative Ambient Audio Engine
 * Pure Web Audio API — no external libs, no network calls.
 * ========================================================= */

(function () {
  'use strict';

  // ----- music theory helpers -----
  const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

  // scale interval sets (in semitones from root)
  const SCALES = {
    'pentMaj' : { name: 'Major Pentatonic', steps: [0, 2, 4, 7, 9] },
    'pentMin' : { name: 'Minor Pentatonic', steps: [0, 3, 5, 7, 10] },
    'aeolian' : { name: 'Aeolian', steps: [0, 2, 3, 5, 7, 8, 10] },
    'dorian'  : { name: 'Dorian',  steps: [0, 2, 3, 5, 7, 9, 10] },
    'lydian'  : { name: 'Lydian',  steps: [0, 2, 4, 6, 7, 9, 11] },
    'mixoly'  : { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  };

  const MOODS = [
    { id: 'mist',    name: 'Mist',     warmth: 0.55, brightness: 0.35, density: 0.35, swing: 0.15 },
    { id: 'dusk',    name: 'Dusk',     warmth: 0.75, brightness: 0.40, density: 0.40, swing: 0.10 },
    { id: 'tide',    name: 'Tide',     warmth: 0.50, brightness: 0.55, density: 0.45, swing: 0.05 },
    { id: 'aurora',  name: 'Aurora',   warmth: 0.35, brightness: 0.75, density: 0.30, swing: 0.20 },
    { id: 'hollow',  name: 'Hollow',   warmth: 0.45, brightness: 0.30, density: 0.25, swing: 0.25 },
    { id: 'ember',   name: 'Ember',    warmth: 0.85, brightness: 0.30, density: 0.50, swing: 0.10 },
    { id: 'glass',   name: 'Glass',    warmth: 0.40, brightness: 0.85, density: 0.40, swing: 0.05 },
    { id: 'meadow',  name: 'Meadow',   warmth: 0.65, brightness: 0.55, density: 0.55, swing: 0.15 },
  ];

  // small seedable PRNG (mulberry32) so a "track id" → reproducible piece
  function rngFromSeed(seed) {
    let t = seed >>> 0;
    return function () {
      t = (t + 0x6D2B79F5) >>> 0;
      let r = t;
      r = Math.imul(r ^ (r >>> 15), r | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  // ----- main engine -----
  class YuragiAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.analyser = null;
      this.bus = {};
      this.composition = null;
      this.timer = null;
      this.startedAt = 0;
      this.elapsed = 0;
      this.isPlaying = false;
      this.muted = false;
      this.modifiers = { bloom: 0.62, grain: 0.46, space: 0.74 };
      this.fx = {};
      this._scheduled = [];
    }

    /** Create AudioContext on first user gesture. */
    async ensureContext() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') await this.ctx.resume();
        return;
      }
      const Ctor = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctor({ latencyHint: 'interactive' });
      this._buildGraph();
    }

    _buildGraph() {
      const ctx = this.ctx;

      // master chain
      this.master = ctx.createGain();
      this.master.gain.value = 0.0;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 3.5;
      compressor.attack.value = 0.01;
      compressor.release.value = 0.25;

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.78;

      this.master.connect(compressor);
      compressor.connect(this.analyser);
      this.analyser.connect(ctx.destination);

      // ----- reverb (synthetic IR) -----
      const reverb = ctx.createConvolver();
      reverb.buffer = this._makeReverbIR(4.2, 2.8);
      const wetGain = ctx.createGain(); wetGain.gain.value = 0.55;
      reverb.connect(wetGain);
      wetGain.connect(this.master);

      // ----- ping-pong-ish stereo delay -----
      const delayL = ctx.createDelay(2.0); delayL.delayTime.value = 0.46;
      const delayR = ctx.createDelay(2.0); delayR.delayTime.value = 0.61;
      const fbL = ctx.createGain(); fbL.gain.value = 0.42;
      const fbR = ctx.createGain(); fbR.gain.value = 0.42;
      const dampL = ctx.createBiquadFilter(); dampL.type = 'lowpass'; dampL.frequency.value = 2400;
      const dampR = ctx.createBiquadFilter(); dampR.type = 'lowpass'; dampR.frequency.value = 2400;
      const merger = ctx.createChannelMerger(2);
      delayL.connect(dampL); dampL.connect(fbL); fbL.connect(delayR);
      delayR.connect(dampR); dampR.connect(fbR); fbR.connect(delayL);
      delayL.connect(merger, 0, 0);
      delayR.connect(merger, 0, 1);
      const delayWet = ctx.createGain(); delayWet.gain.value = 0.35;
      merger.connect(delayWet);
      delayWet.connect(this.master);
      this.fx = { wetGain, delayWet, delayL, delayR };

      // ----- per-voice buses -----
      const makeBus = (gain) => {
        const dry = ctx.createGain(); dry.gain.value = gain;
        const sendReverb = ctx.createGain(); sendReverb.gain.value = 0.7;
        const sendDelay  = ctx.createGain(); sendDelay.gain.value  = 0.3;
        dry.connect(this.master);
        dry.connect(sendReverb); sendReverb.connect(reverb);
        dry.connect(sendDelay);
        sendDelay.connect(delayL);
        sendDelay.connect(delayR);
        return { dry, sendReverb, sendDelay };
      };

      this.bus = {
        pad:     makeBus(0.16),
        bass:    makeBus(0.22),
        pluck:   makeBus(0.30),
        shimmer: makeBus(0.18),
        air:     makeBus(0.10),
      };
      // air has more reverb, less delay
      this.bus.air.sendReverb.gain.value = 0.95;
      this.bus.air.sendDelay.gain.value  = 0.15;

      // ----- soft noise bed (continuous) -----
      this._airSource = this._makePinkNoise();
      this._airFilter = ctx.createBiquadFilter();
      this._airFilter.type = 'bandpass';
      this._airFilter.frequency.value = 800;
      this._airFilter.Q.value = 0.6;
      this._airGain = ctx.createGain();
      this._airGain.gain.value = 0.0;
      this._airSource.connect(this._airFilter);
      this._airFilter.connect(this._airGain);
      this._airGain.connect(this.bus.air.dry);
      this._airSource.start();
      this.setModifiers(this.modifiers);
    }

    _makeReverbIR(seconds, decay) {
      const ctx = this.ctx;
      const rate = ctx.sampleRate;
      const len = Math.floor(rate * seconds);
      const buf = ctx.createBuffer(2, len, rate);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) {
          const t = i / len;
          // exponentially decaying noise, slight low-pass via simple averaging
          const env = Math.pow(1 - t, decay);
          data[i] = (Math.random() * 2 - 1) * env * (0.6 + 0.4 * Math.cos(t * 5));
        }
      }
      return buf;
    }

    _makePinkNoise() {
      // Voss-McCartney-ish via simple lowpass on white
      const ctx = this.ctx;
      const bufSize = ctx.sampleRate * 4;
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < bufSize; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      return src;
    }

    // ---- generation ----
    /** Build a new piece given a numeric seed. */
    generate(seed) {
      const rng = rngFromSeed(seed);

      const rootPC = Math.floor(rng() * 12);
      const scaleId = pick(rng, Object.keys(SCALES));
      const mood = pick(rng, MOODS);
      const bpm = 50 + Math.floor(rng() * 36); // 50–85
      const baseOctave = 3 + Math.floor(rng() * 2); // root octave for bass
      const padOctave = baseOctave + 1;
      const meldOctave = baseOctave + 2;
      const shimmerOctave = baseOctave + 3;

      // chord progression (degree indices into the scale, in scale-step units)
      const scale = SCALES[scaleId].steps;
      const len = scale.length;
      const progLen = 4;
      const progression = [];
      const candidates = [0, 2, 3, 4, 5 % len].filter(d => d < len);
      for (let i = 0; i < progLen; i++) {
        progression.push(candidates[Math.floor(rng() * candidates.length)]);
      }

      const titles = [
        'Silent Snow', 'Distant Thunder', 'Between Tides', 'Glimmer', 'Silver Morning',
        'Breath of Mist', 'Moss', 'Fold of Night', 'Blank Afternoon',
        'Blue Hour', 'Moss & Iron', 'Speechless Lamp', 'Below Sea Level',
        'Brown Room', 'Crest of Wind', 'Geometry of Frost', 'Afterglow',
        'Ebb', 'Forest Memory', 'Soft Collapse',
      ];
      const title = pick(rng, titles);

      const piece = {
        seed,
        rng,
        rootPC,
        rootName: NOTE_NAMES[rootPC],
        scaleId,
        scaleName: SCALES[scaleId].name,
        scaleSteps: scale,
        mood,
        bpm,
        baseOctave, padOctave, meldOctave, shimmerOctave,
        progression,
        title,
        beatSec: 60 / bpm,
      };

      // build a color seed (HSL) influenced by mood & root
      const hueBase = (rootPC * 30 + (mood.brightness * 60) - 30 + 360) % 360;
      const palette = this._palette(hueBase, mood);

      piece.palette = palette;
      this.composition = piece;
      this._lastScheduledBar = null;
      return piece;
    }

    setModifiers(mods) {
      this.modifiers = {
        bloom: Math.max(0, Math.min(1, mods.bloom)),
        grain: Math.max(0, Math.min(1, mods.grain)),
        space: Math.max(0, Math.min(1, mods.space)),
      };
      if (!this.ctx || !this.bus || !this.fx.wetGain) return;

      const now = this.ctx.currentTime;
      const { bloom, grain, space } = this.modifiers;
      const glide = 0.18;
      const setGain = (node, value) => {
        node.gain.cancelScheduledValues(now);
        node.gain.setTargetAtTime(value, now, glide);
      };

      setGain(this.fx.wetGain, 0.28 + space * 0.62);
      setGain(this.fx.delayWet, 0.12 + space * 0.44);
      this.fx.delayL.delayTime.setTargetAtTime(0.32 + space * 0.32, now, glide);
      this.fx.delayR.delayTime.setTargetAtTime(0.43 + space * 0.38, now, glide);

      setGain(this.bus.pad.dry, 0.10 + bloom * 0.15);
      setGain(this.bus.bass.dry, 0.15 + bloom * 0.14);
      setGain(this.bus.pluck.dry, 0.18 + grain * 0.24);
      setGain(this.bus.shimmer.dry, 0.08 + grain * 0.20);
      setGain(this.bus.air.dry, 0.05 + space * 0.10);
    }

    _palette(hueBase, mood) {
      const warm = mood.warmth;
      const bright = mood.brightness;
      const sat = 55 + bright * 22;
      const lum = 36 + bright * 18;
      const norm = (h) => ((h % 360) + 360) % 360;
      return {
        hueBase: norm(hueBase),
        bg:    { h: norm(hueBase),       s: 10 + warm * 8, l: 4 },
        blobs: [
          { h: norm(hueBase + 0),    s: sat,        l: lum,        a: 0.55 },
          { h: norm(hueBase + 42),   s: sat - 8,    l: lum + 6,    a: 0.50 },
          { h: norm(hueBase - 48),   s: sat - 4,    l: lum - 3,    a: 0.45 },
          { h: norm(hueBase + 180),  s: sat - 14,   l: lum + 10,   a: 0.32 },
          { h: norm(hueBase + 95),   s: sat - 10,   l: lum + 4,    a: 0.28 },
          { h: norm(hueBase - 90),   s: sat - 12,   l: lum + 8,    a: 0.25 },
          { h: norm(hueBase + 135),  s: sat - 5,    l: lum - 5,    a: 0.35 },
          { h: norm(hueBase + 210),  s: sat + 5,    l: lum + 15,   a: 0.20 },
        ],
        spark: { h: norm(hueBase + 60), s: 95, l: 75, a: 0.95 },
      };
    }

    // ---- voices ----
    _voicePad(timeStart, durationSec, midiList, color) {
      const ctx = this.ctx;
      const bus = this.bus.pad.dry;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      const fStart = 320 + color.brightness * 600;
      const fEnd   = fStart + 800;
      filter.frequency.setValueAtTime(fStart, timeStart);
      filter.frequency.linearRampToValueAtTime(fEnd, timeStart + durationSec * 0.6);
      filter.frequency.linearRampToValueAtTime(fStart, timeStart + durationSec);
      filter.Q.value = 0.8;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0, timeStart);
      env.gain.linearRampToValueAtTime(0.85, timeStart + durationSec * 0.35);
      env.gain.linearRampToValueAtTime(0.0, timeStart + durationSec);

      filter.connect(env);
      env.connect(this.bus.pad.dry);
      env.connect(this.bus.pad.sendReverb);
      env.connect(this.bus.pad.sendDelay);

      const oscs = [];
      midiList.forEach(midi => {
        for (let i = 0; i < 3; i++) {
          const osc = ctx.createOscillator();
          osc.type = i === 0 ? 'sawtooth' : 'triangle';
          const detuneCents = (i - 1) * (5 + Math.random() * 4);
          osc.frequency.value = midiToFreq(midi);
          osc.detune.value = detuneCents;
          // slow pitch drift
          const lfo = ctx.createOscillator();
          const lfoG = ctx.createGain();
          lfo.frequency.value = 0.07 + Math.random() * 0.1;
          lfoG.gain.value = 4;
          lfo.connect(lfoG); lfoG.connect(osc.detune);
          osc.connect(filter);
          osc.start(timeStart);
          osc.stop(timeStart + durationSec + 0.1);
          lfo.start(timeStart);
          lfo.stop(timeStart + durationSec + 0.1);
          oscs.push(osc, lfo);
        }
      });
      return oscs;
    }

    _voiceBass(t, dur, midi, color) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = midiToFreq(midi - 12);
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.value = midiToFreq(midi - 24);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(0.9, t + 0.6);
      env.gain.linearRampToValueAtTime(0.0, t + dur);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 220 + color.warmth * 140;
      osc.connect(lp); sub.connect(lp); lp.connect(env);
      env.connect(this.bus.bass.dry);
      env.connect(this.bus.bass.sendReverb);
      osc.start(t); sub.start(t);
      osc.stop(t + dur + 0.1); sub.stop(t + dur + 0.1);
    }

    _voicePluck(t, midi, color, vel = 0.7) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = midiToFreq(midi);
      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.value = midiToFreq(midi + 12);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(vel, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.001, t + 2.4);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2400 + color.brightness * 2800, t);
      lp.frequency.exponentialRampToValueAtTime(700, t + 1.5);
      const mix = ctx.createGain(); mix.gain.value = 0.6;
      osc.connect(mix); osc2.connect(mix);
      mix.connect(lp); lp.connect(env);
      env.connect(this.bus.pluck.dry);
      env.connect(this.bus.pluck.sendReverb);
      env.connect(this.bus.pluck.sendDelay);
      osc.start(t); osc2.start(t);
      osc.stop(t + 2.6); osc2.stop(t + 2.6);
    }

    _voiceShimmer(t, midi, color) {
      const ctx = this.ctx;
      // FM-ish bell
      const car = ctx.createOscillator(); car.type = 'sine';
      car.frequency.value = midiToFreq(midi);
      const mod = ctx.createOscillator(); mod.type = 'sine';
      mod.frequency.value = midiToFreq(midi) * 2.01;
      const modG = ctx.createGain(); modG.gain.value = 220;
      mod.connect(modG); modG.connect(car.frequency);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(0.55, t + 0.02);
      env.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
      car.connect(env);
      env.connect(this.bus.shimmer.dry);
      env.connect(this.bus.shimmer.sendReverb);
      env.connect(this.bus.shimmer.sendDelay);
      car.start(t); mod.start(t);
      car.stop(t + 3.6); mod.stop(t + 3.6);
    }

    // ---- transport ----
    play() {
      if (!this.composition) return;
      this.isPlaying = true;
      this.startedAt = this.ctx.currentTime - this.elapsed;
      // fade master in
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setValueAtTime(this.master.gain.value, this.ctx.currentTime);
      this.master.gain.linearRampToValueAtTime(this.muted ? 0 : 0.85, this.ctx.currentTime + 1.2);
      // air
      this._airGain.gain.setValueAtTime(this._airGain.gain.value, this.ctx.currentTime);
      this._airGain.gain.linearRampToValueAtTime(0.18, this.ctx.currentTime + 2.0);
      this._scheduleLoop();
    }

    pause() {
      if (!this.ctx) return;
      this.isPlaying = false;
      this.elapsed = this.ctx.currentTime - this.startedAt;
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setValueAtTime(this.master.gain.value, this.ctx.currentTime);
      this.master.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 0.4);
      this._airGain.gain.linearRampToValueAtTime(0, this.ctx.currentTime + 0.4);
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    }

    setMuted(m) {
      this.muted = m;
      if (!this.ctx) return;
      const target = m ? 0 : (this.isPlaying ? 0.85 : 0);
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.linearRampToValueAtTime(target, this.ctx.currentTime + 0.25);
    }

    /** schedule the next bar of events; calls itself periodically. */
    _scheduleLoop() {
      if (!this.isPlaying) return;
      const ctx = this.ctx;
      const c = this.composition;
      const beat = c.beatSec;
      const barSec = beat * 8; // 8-beat phrases (slow)
      const nowCtx = ctx.currentTime;

      // each call schedules ONE bar starting at the next bar boundary
      const elapsed = nowCtx - this.startedAt;
      const currentBarIdx = Math.floor(elapsed / barSec);
      const nextBarStart = this.startedAt + (currentBarIdx + 1) * barSec;
      const targetBarStart = (this._lastScheduledBar == null)
        ? this.startedAt + currentBarIdx * barSec
        : nextBarStart;

      // Schedule bars until 4 seconds into the future
      let barStart = targetBarStart;
      while (barStart < nowCtx + 4) {
        this._scheduleBar(barStart);
        this._lastScheduledBar = barStart;
        barStart += barSec;
      }

      this.timer = setTimeout(() => this._scheduleLoop(), 1000);
    }

    _scheduleBar(t0) {
      const c = this.composition;
      const beat = c.beatSec;
      const barSec = beat * 8;
      const rng = c.rng;
      const mood = c.mood;
      const palette = c.palette;

      const barIdx = Math.round((t0 - this.startedAt) / barSec);
      const chordDeg = c.progression[barIdx % c.progression.length];

      // build chord: root, third (next-but-one in scale), fifth, etc.
      const chordSteps = [chordDeg, chordDeg + 2, chordDeg + 4];
      const padMidis = chordSteps.map(d =>
        c.rootPC + 12 * c.padOctave + this._scaleStep(c, d)
      );
      const bassMidi = c.rootPC + 12 * c.baseOctave + this._scaleStep(c, chordDeg);

      // pad chord
      this._voicePad(t0, barSec * 1.1, padMidis, mood);

      // bass (one note per bar, sometimes a 5th halfway through)
      this._voiceBass(t0 + 0.05, barSec * 1.05, bassMidi, mood);
      if (rng() < 0.35) {
        this._voiceBass(t0 + barSec * 0.5, barSec * 0.55,
          bassMidi + this._scaleStep(c, 4) - this._scaleStep(c, 0), mood);
      }

      // melody plucks: spread across the bar with swing/rests
      const baseDensity = 0.35 + mood.density * 0.6;
      const grainMod = this.modifiers ? this.modifiers.grain : 0.46;
      const slots = 16; // 16th-notes within the bar
      for (let i = 0; i < slots; i++) {
        if (rng() < (baseDensity + grainMod * 0.45) / slots * 5) {
          const swing = (i % 2 === 1 ? mood.swing * beat * 0.25 : 0);
          const t = t0 + (i / slots) * barSec + swing + (rng() - 0.5) * 0.04;
          // melodic step from current chord plus optional passing tone
          const variants = [chordDeg, chordDeg + 2, chordDeg + 4, chordDeg + 7,
                            chordDeg - 2, chordDeg + 6];
          const step = pick(rng, variants);
          const midi = c.rootPC + 12 * c.meldOctave + this._scaleStep(c, step);
          this._voicePluck(t, midi, mood, 0.35 + rng() * 0.4);
        }
      }

      // shimmer: rare, sparse, in upper register
      const shimmerCount = Math.floor(rng() * 3); // 0–2 per bar
      for (let i = 0; i < shimmerCount; i++) {
        const t = t0 + rng() * barSec * 0.9;
        const step = pick(rng, [chordDeg, chordDeg + 4, chordDeg + 7, chordDeg + 9]);
        const midi = c.rootPC + 12 * c.shimmerOctave + this._scaleStep(c, step);
        this._voiceShimmer(t, midi, mood);
      }
    }

    /** map a "scale step" (which can wrap & go negative) to a chromatic semitone offset from root. */
    _scaleStep(comp, step) {
      const steps = comp.scaleSteps;
      const len = steps.length;
      const oct = Math.floor(step / len);
      const idx = ((step % len) + len) % len;
      return steps[idx] + oct * 12;
    }

    // ---- analysis api ----
    getAnalysis(out) {
      if (!this.analyser) {
        out.bass = 0; out.mid = 0; out.high = 0; out.energy = 0;
        return out;
      }
      const N = this.analyser.frequencyBinCount;
      if (!this._fftBuf || this._fftBuf.length !== N) this._fftBuf = new Uint8Array(N);
      this.analyser.getByteFrequencyData(this._fftBuf);

      // band ranges (rough)
      const sr = this.ctx.sampleRate;
      const binHz = sr / 2 / N;
      const idx = (hz) => Math.min(N - 1, Math.max(0, Math.floor(hz / binHz)));
      const avg = (a, b) => {
        let s = 0, n = 0;
        for (let i = a; i <= b; i++) { s += this._fftBuf[i]; n++; }
        return n ? s / n / 255 : 0;
      };
      out.bass   = avg(idx(30),   idx(180));
      out.lowMid = avg(idx(180),  idx(500));
      out.mid    = avg(idx(500),  idx(2000));
      out.high   = avg(idx(2000), idx(8000));
      out.air    = avg(idx(8000), idx(15000));
      out.energy = (out.bass * 1.2 + out.lowMid + out.mid + out.high * 0.7) / 4;
      out.fft = this._fftBuf;
      return out;
    }
  }

  // expose
  window.YuragiAudio = YuragiAudio;
  window.YuragiTheory = { NOTE_NAMES, SCALES, MOODS, rngFromSeed };
})();
