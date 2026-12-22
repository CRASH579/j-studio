// The transport (top bar): play/stop, tempo bound to setcpm(bpm/4), bar:beat:sixteenth, and the
// playback-health readout. Play loads the song's sounds first (preload.js), then starts; after each evaluation
// while playing, the sounds of the next @bars bars load in the background. Each play is measured (health.js) and
// stored as one `playback_sessions` row.
import { invoke } from '@tauri-apps/api/core';
import { startDrag } from './drag.js';
import { setTempo } from './edits.js';
import { createHealthMeter, formatHealth, healthDetail, playbackError } from './health.js';
import { createOwner } from './owner.js';
import { preloadSounds } from './preload.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function createTransport({ engine, songs, status }) {
  const meter = createHealthMeter();
  let startToken = 0;
  let loading = false;
  let gapTimer;
  let playSong = null; // the song a play started in: the session is filed under it, whatever is open when it stops
  const current = () => status.error?.();
  const playError = createOwner(status, current);
  const loadError = createOwner(status, current);
  const recordError = createOwner(status, current);

  function show() {
    $('play').classList.toggle('on', engine.playing);
    $('play').classList.toggle('loading', loading);
    const tempo = engine.model.bpm;
    $('bpmv').textContent = tempo ? tempo.value : Math.round(engine.cps * 240);
    $('bpm').classList.toggle('ro', engine.model.fixedTempo);
  }

  const failedText = (failed) => (failed.length ? `could not load: ${failed.join(', ')}` : '');

  async function play() {
    if (engine.playing || loading) return;
    const token = ++startToken;
    playSong = songs.current();
    loading = true;
    show();
    try {
      const pattern = await engine.prepare();
      if (!pattern || token !== startToken) return;
      const bars = songs.bars();
      const preload = await preloadSounds(pattern, 0, bars, engine.cps, (done, total, failed) => {
        if (token === startToken) status({ text: `loading sounds ${done}/${total}${failed ? ` · ${failed} failed` : ''}` });
      });
      if (token !== startToken) return;
      status({ text: '' });
      if (preload.failed.length) loadError.fail(failedText(preload.failed));
      else loadError.ok();
      meter.start({
        nowMs: performance.now(),
        iso: new Date().toISOString(),
        latencyMs: engine.latencyMs,
        tickMs: engine.tickMs,
        preload: { bars, sounds: preload.sounds, failed: preload.failed.length, ms: Math.round(preload.ms) },
      });
      gapTimer = setInterval(() => meter.tick(performance.now()), 100);
      await engine.start();
      playError.ok();
    } catch (err) {
      clearInterval(gapTimer);
      meter.stop(new Date().toISOString()); // a start that failed after the meter started: nothing plays, so no session
      if (token === startToken) playError.fail(`could not play: ${err.message}`); // e.g. a query-time error
    } finally {
      if (token === startToken) loading = false; // a stop or a newer play owns the flag now
      show();
    }
  }

  // After an evaluation while playing (⌘↵, a panel edit, a new row or note): load what the next @bars bars play,
  // so new sounds do not drop their first hits. One load at a time, always for the newest pattern.
  let preloading = null;
  let nextPattern = null;
  function evaluated(pattern) {
    status({ playback: null }); // a new pattern plays: an error raised by the old one is gone (it is raised again if not)
    if (!engine.playing) return;
    nextPattern = pattern;
    preloading ??= (async () => {
      try {
        while (nextPattern) {
          const p = nextPattern;
          nextPattern = null;
          try {
            const from = Math.floor(Math.max(0, engine.heardCycle() ?? 0));
            const result = await preloadSounds(p, from, from + songs.bars(), engine.cps, () => {});
            meter.loads(result.fonts); // new soundfont loads: samples and wavetables log theirs, soundfonts do not
            if (result.failed.length) loadError.fail(failedText(result.failed));
            else loadError.ok();
          } catch (err) {
            status({ playback: err.message }); // the pattern throws when queried: it plays nothing
          }
        }
      } finally {
        preloading = null; // never left stuck: background preloading keeps working after an error
      }
    })();
  }

  function stop() {
    startToken++; // a start still loading sounds will not start
    if (loading) {
      loading = false;
      status({ text: '' }); // the `loading sounds n/m` progress
      show();
    }
    engine.stop();
  }

  // Strudel's scheduler started or stopped (also by its own keys).
  function toggled(started) {
    show();
    if (started) return;
    clearInterval(gapTimer);
    const session = meter.stop(new Date().toISOString());
    if (!session) return;
    showHealth(session);
    invoke('record_playback', { session: { ...session, song: playSong } })
      .then(() => recordError.ok())
      .catch((err) => recordError.fail(`${err}`));
  }

  function showHealth(s) {
    const el = $('health');
    el.textContent = formatHealth(s);
    el.title = healthDetail(s);
    el.classList.toggle('bad', s.lateEvents + s.loadDrops + s.lateDrops > 0);
  }

  // Tempo: drag the box up/down or use the arrow keys. Heard at once (the scheduler's cps), written to setcpm.
  function setBpm(bpm, t0, edit = engine.edit) {
    bpm = clamp(Math.round(bpm), 40, 240);
    const change = setTempo(engine.model, bpm);
    if (!change) return; // a computed tempo (fixedTempo): nothing to write
    engine.setCps(bpm / 240);
    edit(change, { heard: true, t0 });
    show();
  }
  $('bpm').addEventListener('pointerdown', (e) => {
    if ($('bpm').classList.contains('ro') || engine.stale) return;
    const b0 = engine.model.bpm?.value ?? Math.round(engine.cps * 240);
    const y0 = e.clientY;
    startDrag(e, engine, (ev, edit) => {
      const bpm = clamp(Math.round(b0 + (y0 - ev.clientY) / 3), 40, 240);
      if (bpm !== engine.model.bpm?.value) setBpm(bpm, ev.timeStamp, edit);
    });
  });
  $('bpm').addEventListener('keydown', (e) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || $('bpm').classList.contains('ro') || engine.stale) return;
    e.preventDefault();
    setBpm((engine.model.bpm?.value ?? Math.round(engine.cps * 240)) + (e.key === 'ArrowUp' ? 1 : -1), e.timeStamp);
  });
  $('play').addEventListener('click', () => play().catch((err) => status({ error: `${err}` })));
  $('stop').addEventListener('click', stop);
  // Strudel's log: drops and loads for the meter, and errors raised while the song plays for the status line.
  document.addEventListener('strudel.log', (e) => {
    meter.logged(e.detail);
    const playback = playbackError(e.detail);
    if (playback) status({ playback });
  });

  // Once per frame: the position readout and, while playing, the live health numbers.
  function frame(gapMs, heard) {
    if (heard === null) return;
    meter.frame(gapMs);
    const c = Math.max(0, heard);
    const bar = Math.floor(c);
    const s16 = Math.floor((c - bar) * 16);
    $('posv').textContent = `${bar + 1}:${Math.floor(s16 / 4) + 1}:${(s16 % 4) + 1}`;
    const snap = meter.snapshot();
    if (snap) showHealth(snap);
  }

  return {
    play: () => play().catch((err) => status({ error: `${err}` })),
    stop,
    toggle: () => (engine.playing || loading ? stop() : play().catch((err) => status({ error: `${err}` }))),
    toggled,
    evaluated,
    show,
    frame,
    scheduled: (t, now) => meter.scheduled(t, now),
    edit: (times) => meter.edit(times),
    key: (latencyMs) => meter.key(latencyMs),
  };
}
