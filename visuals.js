/* =========================================================
 * Lucids · Audio-reactive Visuals
 * Canvas 2D, drifting aurora blobs + waveform ring + sparks.
 * ========================================================= */

(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const lerp  = (a, b, t) => a + (b - a) * t;

  function hsla(c, alphaMul = 1) {
    const a = clamp((c.a == null ? 1 : c.a) * alphaMul, 0, 1);
    return `hsla(${c.h}, ${c.s}%, ${c.l}%, ${a})`;
  }

  class YuragiVisuals {
    constructor(canvas, audio) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.audio = audio;
      this.dpr = 1;
      this.w = 0;
      this.h = 0;

      this.blobs = [];
      this.particles = [];
      this.waveBuf = new Uint8Array(1024);

      this.analysis = { bass: 0, lowMid: 0, mid: 0, high: 0, air: 0, energy: 0 };
      this.smooth = { bass: 0, mid: 0, high: 0, energy: 0 };
      this.modifiers = { bloom: 0.62, grain: 0.46, space: 0.74 };

      this.composition = null;
      this.palette = null;

      this.running = false;
      this.lastTime = 0;
      this.elapsed = 0;
      this._frame = this._frame.bind(this);

      window.addEventListener('resize', () => this.resize());
      this.resize();
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth, h = window.innerHeight;
      this.dpr = dpr;
      this.w = w; this.h = h;
      this.canvas.width  = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.canvas.style.width  = w + 'px';
      this.canvas.style.height = h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    setComposition(comp) {
      this.composition = comp;
      this.palette = comp.palette;
      this._initBlobs();
      this._fadeIn = 0; // for crossfade after regenerate
    }

    _initBlobs() {
      const palette = this.palette;
      const colors = palette.blobs;
      this.blobs = colors.map((color, i) => {
        const seedRng = window.YuragiTheory.rngFromSeed(
          ((this.composition.seed || 1) * 9301 + i * 49297) >>> 0
        );
        return {
          color,
          cx: 0.2 + seedRng() * 0.6,
          cy: 0.2 + seedRng() * 0.6,
          baseRadius: 0.45 + seedRng() * 0.45,
          phase: seedRng() * TAU,
          speed: 0.03 + seedRng() * 0.12,
          orbX: 0.15 + seedRng() * 0.25,
          orbY: 0.15 + seedRng() * 0.25,
          lx: 1 + seedRng() * 2, // Lissajous x freq
          ly: 1 + seedRng() * 2, // Lissajous y freq
          phaseR: seedRng() * TAU,
          dir: seedRng() < 0.5 ? -1 : 1,
        };
      });
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.lastTime = performance.now();
      requestAnimationFrame(this._frame);
    }

    stop() { this.running = false; }

    setModifiers(mods) {
      this.modifiers = {
        bloom: clamp(mods.bloom, 0, 1),
        grain: clamp(mods.grain, 0, 1),
        space: clamp(mods.space, 0, 1),
      };
    }

    _frame(now) {
      if (!this.running) return;
      const dt = Math.min(0.06, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.elapsed += dt;

      this.audio.getAnalysis(this.analysis);
      // smoothing
      const smoothK = 1 - Math.pow(0.001, dt);
      this.smooth.bass   = lerp(this.smooth.bass,   this.analysis.bass,   smoothK);
      this.smooth.mid    = lerp(this.smooth.mid,    this.analysis.mid,    smoothK);
      this.smooth.high   = lerp(this.smooth.high,   this.analysis.high,   smoothK);
      this.smooth.energy = lerp(this.smooth.energy, this.analysis.energy, smoothK * 0.8);

      this._fadeIn = Math.min(1, (this._fadeIn || 0) + dt / 1.4);

      this._draw(dt);
      requestAnimationFrame(this._frame);
    }

    _draw(dt) {
      const ctx = this.ctx;
      const w = this.w, h = this.h;
      if (!w || !h || !this.palette) return;

      // ---- background fill (every frame, fully opaque, so blobs don't accumulate to white) ----
      const bg = this.palette.bg;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = `hsl(${bg.h}, ${bg.s}%, ${bg.l}%)`;
      ctx.fillRect(0, 0, w, h);

      // ---- aurora blobs (additive but with a dark center hole near the play button) ----
      ctx.globalCompositeOperation = 'screen';
      const energy = this.smooth.energy;
      const bass = this.smooth.bass;
      const mid = this.smooth.mid;
      const bloomMod = this.modifiers.bloom;
      const grainMod = this.modifiers.grain;
      const spaceMod = this.modifiers.space;

      const minDim = Math.min(w, h);
      const ccx = w / 2, ccy = h / 2;
      this.blobs.forEach((b, i) => {
        b.phase += dt * b.speed * (1 + energy * 0.8) * b.dir;
        b.phaseR += dt * (b.speed * 1.7);
        // Lissajous-style orbital movement
        const cx = (b.cx + Math.cos(b.phase * b.lx + i)       * b.orbX
                         + Math.sin(b.phase * 1.7)            * b.orbX * 0.4) * w;
        const cy = (b.cy + Math.sin(b.phase * b.ly + i * 1.3) * b.orbY
                         + Math.cos(b.phase * 0.8)            * b.orbY * 0.5) * h;

        const breathe = 0.92 + Math.sin(b.phaseR) * 0.12;
        const bassPulse = 1 + bass * 0.65;
        const midPulse  = 1 + mid * 0.25;
        const r = b.baseRadius * breathe * bassPulse * midPulse * minDim * (0.68 + bloomMod * 0.62);

        const c = b.color;
        const fade = this._fadeIn;
        const grd = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        grd.addColorStop(0,    hsla(c, (0.45 + bloomMod * 0.65) * fade));
        grd.addColorStop(0.3,  hsla(c, (0.32 + bloomMod * 0.48) * fade));
        grd.addColorStop(0.65, hsla(c, (0.12 + bloomMod * 0.24) * fade));
        grd.addColorStop(1,    hsla(c, 0));
        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, w, h);
      });

      // ---- dynamic sweeping light beam ----
      ctx.globalCompositeOperation = 'screen';
      const beamAngle = this.elapsed * 0.15;
      const beamW = minDim * (0.035 + spaceMod * 0.05 + energy * 0.1);
      ctx.translate(ccx, ccy);
      ctx.rotate(beamAngle);
      const beamGrad = ctx.createLinearGradient(-beamW, 0, beamW, 0);
      const beamCol = this.palette.blobs[0];
      beamGrad.addColorStop(0, hsla({ h: beamCol.h, s: 40, l: 80, a: 0 }));
      beamGrad.addColorStop(0.5, hsla({ h: beamCol.h, s: 60, l: 90, a: 0.06 + spaceMod * 0.18 + energy * 0.15 }));
      beamGrad.addColorStop(1, hsla({ h: beamCol.h, s: 40, l: 80, a: 0 }));
      ctx.fillStyle = beamGrad;
      ctx.fillRect(-beamW, -h*2, beamW*2, h*4);
      ctx.rotate(-beamAngle);
      ctx.translate(-ccx, -ccy);

      // ---- soft center bloom (color-tinted) ----
      const bloomR = minDim * (0.08 + bloomMod * 0.16 + energy * 0.15);
      const bloomCol = this.palette.blobs[1];
      const bloom = ctx.createRadialGradient(ccx, ccy, 0, ccx, ccy, bloomR);
      bloom.addColorStop(0, hsla({ h: bloomCol.h, s: 50, l: 70, a: 0.08 + bloomMod * 0.26 + energy * 0.25 }));
      bloom.addColorStop(1, hsla({ h: bloomCol.h, s: 35, l: 50, a: 0 }));
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, w, h);

      // ---- sparkles for high frequencies ----
      const high = this.smooth.high;
      if (high > 0.08 && Math.random() < high * (0.8 + grainMod * 2.4)) {
        const count = 1 + Math.floor(high * (3 + grainMod * 8));
        for (let i = 0; i < count; i++) {
          const r = Math.pow(Math.random(), 1.4) * minDim * 0.85;
          const a = Math.random() * TAU;
          this.particles.push({
            x: ccx + Math.cos(a) * r,
            y: ccy + Math.sin(a) * r,
            vx: (Math.random() - 0.5) * 24,
            vy: (Math.random() - 0.5) * 24 - 8,
            life: 1,
            maxLife: 0.8 + Math.random() * 1.6,
            size: 0.8 + Math.random() * 1.8,
            color: this.palette.spark,
          });
        }
      }
      this._drawParticles(ctx, dt);

      // ---- subtle horizon/grid lines ----
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = 1;
      const bgLineCol = hsla({ h: bg.h, s: bg.s, l: bg.l + 10, a: 0.1 + energy * 0.1 });
      ctx.strokeStyle = bgLineCol;
      ctx.beginPath();
      // draw a few horizontal lines that move up
      const lineSpacing = h * (0.11 + spaceMod * 0.08);
      const offset = (this.elapsed * (10 + grainMod * 28)) % lineSpacing;
      for (let y = -lineSpacing; y < h + lineSpacing; y += lineSpacing) {
        const drawY = y + offset;
        ctx.moveTo(0, drawY);
        ctx.lineTo(w, drawY);
      }
      ctx.stroke();

      // ---- waveform ring (complex nested rings) ----
      this._drawWaveRing(ctx, ccx, ccy, minDim);
    }

    _drawWaveRing(ctx, cx, cy, minDim) {
      // get time-domain data
      const an = this.audio && this.audio.analyser;
      if (!an) return;
      const N = an.fftSize;
      if (!this._timeBuf || this._timeBuf.length !== N) this._timeBuf = new Uint8Array(N);
      an.getByteTimeDomainData(this._timeBuf);

      const energy = this.smooth.energy;
      const bass = this.smooth.bass;

      // Make the rings larger now that the center is empty
      const bloomMod = this.modifiers.bloom;
      const grainMod = this.modifiers.grain;
      const baseR = minDim * (0.22 + bloomMod * 0.12) + bass * minDim * 0.08;
      const amp   = minDim * (0.02 + grainMod * 0.045) * (1 + energy * 2.0);
      const segments = 240;
      const palette = this.palette;

      ctx.globalCompositeOperation = 'screen';
      
      // Draw 3 nested overlapping rings with different phases and frequencies
      for (let ring = 0; ring < 3; ring++) {
        ctx.lineWidth = 1.5 - ring * 0.4;
        const c = palette.blobs[(ring + 1) % palette.blobs.length];
        ctx.strokeStyle = hsla({ h: c.h, s: c.s, l: 75 + ring*5, a: 0.4 + energy * 0.5 });
        
        ctx.beginPath();
        const rOffset = ring * minDim * 0.05;
        const currentBaseR = baseR + rOffset;
        
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          const angle = t * TAU - Math.PI / 2 + (this.elapsed * 0.2 * (ring % 2 === 0 ? 1 : -1));
          
          // Sample a position from time-domain with a phase shift per ring
          const sIdx = (Math.floor(t * N) + ring * Math.floor(N/3)) % N;
          const v = (this._timeBuf[sIdx] - 128) / 128; // -1..1
          
          // Add low-frequency structural modulation
          const structuralMod = Math.sin(t * TAU * (3 + ring) + this.elapsed) * 0.5 * bass;
          
          const r = currentBaseR + (v + structuralMod) * amp * (1 - ring * 0.2);
          const px = cx + Math.cos(angle) * r;
          const py = cy + Math.sin(angle) * r;
          
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }

    _drawParticles(ctx, dt) {
      ctx.globalCompositeOperation = 'lighter';
      // physics + draw
      this.particles = this.particles.filter(p => {
        p.life -= dt / p.maxLife;
        if (p.life <= 0) return false;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= 0.96;
        p.vy *= 0.96;
        const a = clamp(p.life, 0, 1);
        const col = p.color;
        const grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * 6);
        grd.addColorStop(0,   hsla({ h: col.h, s: col.s, l: col.l, a: 0.95 * a }));
        grd.addColorStop(0.5, hsla({ h: col.h, s: col.s, l: col.l, a: 0.35 * a }));
        grd.addColorStop(1,   hsla({ h: col.h, s: col.s, l: col.l, a: 0 }));
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 6, 0, TAU);
        ctx.fill();
        return true;
      });
    }
  }

  window.YuragiVisuals = YuragiVisuals;
})();
