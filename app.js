/* =========================================================
 * Lucids · App orchestration
 * Bootstraps audio + visuals, handles UI, regenerate, share.
 * ========================================================= */

(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  // ----- elements -----
  const elPlay     = $('#play');
  const elRegen    = $('#regen');
  const elShare    = $('#share');
  const elMute     = $('#muteToggle');
  const elImmersive = $('#immersive');
  const elMuteIcon = $('#muteIcon');
  const elHint     = $('#hint');
  const elDockHint = $('#dockHint');
  const elPieceMood = $('#pieceMood');
  const elPieceTitle = $('#pieceTitle');
  const elPieceKey = $('#pieceKey');
  const elPieceTempo = $('#pieceTempo');
  const elPieceSeed = $('#pieceSeed');
  const elModBloom = $('#modBloom');
  const elModGrain = $('#modGrain');
  const elModSpace = $('#modSpace');
  const canvas     = $('#vis');

  // ----- engines -----
  const audio = new window.YuragiAudio();
  const visuals = new window.YuragiVisuals(canvas, audio);

  // ----- helpers -----
  function fmtSeed(seed) {
    const ms = Date.now();
    const hex = (seed >>> 0).toString(16).padStart(6, '0');
    return `gen-${ms}-${hex}`;
  }

  function setPlayState(state) {
    elPlay.dataset.state = state; // 'idle' | 'loading' | 'playing'
  }

  function fmtShortSeed(seed) {
    return `seed ${(seed >>> 0).toString(16).padStart(8, '0').slice(0, 6)}`;
  }

  // seed in URL hash so a piece is shareable (and reloadable)
  function readSeedFromHash() {
    const m = window.location.hash.match(/seed=(\d+)/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
    return null;
  }
  function writeSeedToHash(seed, trackId) {
    history.replaceState(null, '', `#seed=${seed}&id=${encodeURIComponent(trackId)}`);
  }

  // ----- composition -----
  let currentTrackId = '';
  function makeNewSeed() {
    return (Math.floor(Math.random() * 0xffffffff)) >>> 0;
  }

  function generateAndDisplay(seed) {
    const piece = audio.generate(seed);
    currentTrackId = fmtSeed(seed);

    visuals.setComposition(piece);
    renderPiece(piece);
    writeSeedToHash(seed, currentTrackId);
  }

  function renderPiece(piece) {
    elPieceMood.textContent = `${piece.mood.name} neural score`;
    elPieceTitle.textContent = piece.title;
    elPieceKey.textContent = `${piece.rootName} ${piece.scaleName}`;
    elPieceTempo.textContent = `${piece.bpm} BPM`;
    elPieceSeed.textContent = fmtShortSeed(piece.seed);
  }

  function readModulators() {
    return {
      bloom: Number(elModBloom.value) / 100,
      grain: Number(elModGrain.value) / 100,
      space: Number(elModSpace.value) / 100,
    };
  }

  function applyModulators() {
    const mods = readModulators();
    audio.setModifiers(mods);
    visuals.setModifiers(mods);
  }

  // ----- transport / interactions -----
  let starting = false;
  async   function start() {
    elDockHint.classList.remove('is-show');
    if (starting) return;
    starting = true;
    setPlayState('loading');
    try {
      await audio.ensureContext();
      
      if (audio.ctx.state === 'suspended') {
        setPlayState('idle');
        return;
      }

      if (!audio.isPlaying) {
        audio.play();
      }
      setPlayState('playing');
    } catch (e) {
      console.warn(e);
      setPlayState('idle');
    } finally {
      starting = false;
    }
  }
  function pause() {
    audio.pause();
    setPlayState('idle');
  }
  function toggle() { audio.isPlaying ? pause() : start(); }

  elPlay.addEventListener('click', toggle);

  elRegen.addEventListener('click', async () => {
    const seed = makeNewSeed();
    generateAndDisplay(seed);
  });

  elShare.addEventListener('click', async () => {
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Lucids', url });
      } else {
        await navigator.clipboard.writeText(url);
        flashHint('Link copied');
      }
    } catch (e) {
      try { await navigator.clipboard.writeText(url); flashHint('Link copied'); }
      catch { flashHint('Copy failed'); }
    }
  });

  let muted = false;
  elMute.addEventListener('click', () => {
    muted = !muted;
    audio.setMuted(muted);
    elMuteIcon.innerHTML = muted
      ? '<path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45.05-.63zM19 12c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.96 8.96 0 0021 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 003.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>'
      : '<path d="M5 9v6h4l5 5V4L9 9H5zm11.5 3a4.5 4.5 0 00-2.5-4v8a4.5 4.5 0 002.5-4z"/>';
  });

  async function enterImmersive() {
    elDockHint.classList.remove('is-show');
    document.body.classList.add('is-immersive');
    try {
      if (!audio.isPlaying) await start();
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      }
    } catch (e) {
      document.body.classList.remove('is-immersive');
      flashHint('Fullscreen blocked');
    }
  }

  elImmersive.addEventListener('click', enterImmersive);

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      document.body.classList.remove('is-immersive');
    }
  });

  [elModBloom, elModGrain, elModSpace].forEach((input) => {
    input.addEventListener('input', applyModulators);
  });

  let hintTimer = null;
  function flashHint(text) {
    elHint.textContent = text;
    elHint.classList.remove('is-hidden');
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      elHint.classList.add('is-hidden');
    }, 1800);
  }

  // keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    if (e.key.toLowerCase() === 'r') { elRegen.click(); }
    if (e.key.toLowerCase() === 'm') { elMute.click(); }
    if (e.key.toLowerCase() === 'f') { enterImmersive(); }
  });

  // tap-anywhere-to-start hint (mobile-friendly)
  document.addEventListener('pointerdown', (e) => {
    if (document.body.classList.contains('is-immersive')) {
      generateAndDisplay(makeNewSeed());
      return;
    }
    if (audio.isPlaying) return;
    if (e.target.closest('button')) return; // buttons handle themselves
    elDockHint.classList.remove('is-show');
    start();
  }, { once: false });

  // ----- boot -----
  const seedFromHash = readSeedFromHash();
  const initialSeed = seedFromHash != null ? seedFromHash : makeNewSeed();
  generateAndDisplay(initialSeed);
  applyModulators();
  visuals.start();

  setPlayState('idle');
  setTimeout(() => {
    if (!audio.isPlaying) elDockHint.classList.add('is-show');
  }, 700);
})();
