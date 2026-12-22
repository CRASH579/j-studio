// The playback-health meter and the sounds a song needs. Pure.

// Distinct sample, soundfont and wavetable loads needed by these haps. `lookup(key)` is superdough's getSound.
// Synths (no load) and unknown sounds are skipped. The key matches superdough: `${bank}_${s}` when banked
// (superdough.mjs:560).
export function soundRequests(haps, lookup) {
  const requests = new Map();
  for (const hap of haps) {
    const value = hap.value;
    if (!hap.hasOnset() || typeof value !== 'object' || typeof value?.s !== 'string') continue;
    const key = value.bank ? `${value.bank}_${value.s}` : value.s;
    const sound = lookup(key);
    const type = sound?.data?.type;
    if (type !== 'sample' && type !== 'soundfont' && type !== 'wavetable') continue;
    // The file a sample or soundfont plays depends on its sound, index and pitch.
    const id = [key, value.n ?? 0, value.note ?? '', value.freq ?? ''].join('|');
    if (!requests.has(id)) requests.set(id, { key, type, value, data: sound.data });
  }
  return [...requests.values()];
}

// One play, measured. Fields match store::PlaybackSession (camelCase).
// - late: events handed to the audio output after their start time (superdough then skips them)
// - load drops: samples superdough skipped because their file loaded after their start time
//   ("took too long", sampler.mjs:323)
// - late drops: events whose sound finished loading after their start time ("skip hap: still loading",
//   superdough.mjs:603)
//   Strudel's logger drops a repeat of the same message within 1 s (core/logger.mjs:16): both are lower bounds.
// - late loads: sample fetches that started after playback started (sampler.mjs:114, type 'load-sample'),
//   and wavetable fetches (wavetable.mjs:114, type 'load-table'), plus soundfont loads by the background
//   preload (fontloader.mjs logs none; preload.js counts them, see `unlogged`). The logged part is a lower
//   bound: a note-keyed bank labels every note "piano:0", and Strudel's logger drops a repeat of the same
//   message within 1 s.
// - late drops also include a wavetable still loading at its start time ("[wavetable] still loading",
//   wavetable.mjs:254)
// - stall: the longest delay of a 100 ms main-thread timer beyond its interval
// - frames: animation frames, and those more than 25 ms apart (at least one frame missed at 60 fps)
// - edits: panel edits; the longest time from the input event to the code updated, to the change applied
//   (a live value set or the new pattern installed), and to the first scheduled event carrying it
// - keys: notes played on Keys; the longest time from the key press to the note's scheduled start
export function createHealthMeter(intervalMs = 100) {
  let s;
  const num = (v) => (Number.isFinite(v) ? v : 0);
  // Only finite numbers reach a column: a NaN becomes null in JSON, which the Rust store rejects for an f64.
  const max = (key, value) => Number.isFinite(value) && (s[key] = Math.max(s[key], value));
  return {
    start({ nowMs, iso, latencyMs, tickMs, preload }) {
      s = {
        startedAt: iso,
        lastTick: num(nowMs),
        latencyMs: num(latencyMs),
        tickMs: num(tickMs),
        preloadBars: num(preload.bars),
        preloadSounds: num(preload.sounds),
        preloadFailed: num(preload.failed),
        preloadMs: num(preload.ms),
        lateEvents: 0,
        maxLateMs: 0,
        loadDrops: 0,
        lateDrops: 0,
        lateLoads: 0,
        maxMainThreadGapMs: 0,
        frames: 0,
        slowFrames: 0,
        panelEdits: 0,
        maxEditDocMs: 0,
        maxEditApplyMs: 0,
        maxEditHeardMs: 0,
        keyNotes: 0,
        maxKeyLatencyMs: 0,
      };
    },
    scheduled(eventTime, audioTime) {
      if (!s || !Number.isFinite(eventTime) || !Number.isFinite(audioTime) || eventTime >= audioTime) return;
      s.lateEvents++;
      max('maxLateMs', (audioTime - eventTime) * 1000);
    },
    logged({ message, type }) {
      if (!s) return;
      if (message.includes('took too long')) s.loadDrops++;
      if (message.includes('skip hap: still loading')) s.lateDrops++;
      // preload.js plays wavetables in the past to load them; superdough logs that as still loading
      else if (message.includes('[wavetable] still loading') && !message.includes('"preload ')) s.lateDrops++;
      if (type === 'load-sample' || type === 'load-table') s.lateLoads++;
    },
    loads(n) {
      if (s && Number.isFinite(n)) s.lateLoads += n;
    },
    tick(nowMs) {
      if (!s || !Number.isFinite(nowMs)) return;
      max('maxMainThreadGapMs', nowMs - s.lastTick - intervalMs);
      s.lastTick = nowMs;
    },
    frame(gapMs) {
      if (!s) return;
      s.frames++;
      if (gapMs > 25) s.slowFrames++;
    },
    edit({ docMs, applyMs, heardMs }) {
      if (!s) return;
      s.panelEdits++;
      max('maxEditDocMs', docMs);
      max('maxEditApplyMs', applyMs);
      max('maxEditHeardMs', heardMs);
    },
    key(latencyMs) {
      if (!s) return;
      s.keyNotes++;
      max('maxKeyLatencyMs', latencyMs);
    },
    snapshot() {
      return s && { ...s };
    },
    stop(iso) {
      if (!s) return undefined;
      const { lastTick, ...done } = s;
      s = undefined;
      return { ...done, endedAt: iso };
    },
  };
}

// Strudel's messages for errors raised while a song plays (its scheduler swallows them and only logs).
export function playbackError({ message }) {
  return /^\[(cyclist|getSchedule|query|superdough)\] error|^\[sampler\] could not load/.test(message) ? message : null;
}

// The top bar's readout (the mock's `late 0 · drop 0`).
export const formatHealth = ({ lateEvents, loadDrops, lateDrops }) => `late ${lateEvents} · drop ${loadDrops + lateDrops}`;
// Its hover title: the numbers behind it.
export const healthDetail = (s) =>
  `max late ${Math.round(s.maxLateMs)} ms · load drops ${s.loadDrops} · late drops ${s.lateDrops} · loads after start ${s.lateLoads} · ` +
  `stall ${Math.round(s.maxMainThreadGapMs)} ms · slow frames ${s.slowFrames}/${s.frames} · lookahead ${s.latencyMs} ms`;
