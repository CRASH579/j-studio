// Load every sample and soundfont the song plays in a span of bars before
// they are needed: bars [0, @bars) before playback starts (the header's @bars, default 32), and bars
// [heard, heard + @bars) after each evaluation while playing. superdough drops a sample that finishes loading
// after its start time (strudel/packages/superdough/sampler.mjs:321-327), so without this the first play of a
// song, or a newly added sound, drops notes. Strudel's transpiler already awaits `samples(...)` calls in the
// song (transpiler/plugin-sample.mjs:17-27).
import { freqToMidi, getSoundIndex, noteToMidi, State, TimeSpan } from '@strudel/core';
import { getFontBufferSource } from '@strudel/soundfonts';
import { getAudioContext, getSampleBuffer, getSampleInfo, getSound, onTriggerSynth } from '@strudel/webaudio';
import { soundRequests } from './health.js';

// Loads the sounds of cycles [from, to). Returns { sounds, fonts, failed: [keys], ms }: `fonts` counts the
// soundfont loads this call really began (a `name:::midi` not loaded before in this app session). superdough
// does not log those, so Task 12 adds them to the meter with `meter.loads(fonts)`; sample and wavetable loads
// reach the meter as 'load-sample' and 'load-table' log lines. onProgress(done, total, failedSoFar) runs after
// each load.
// A pattern that throws when queried rejects with that error. Pattern.queryArc would log `[query] error` and
// return no events, which looks like a song with no sounds.
export async function preloadSounds(pattern, from, to, cps, onProgress) {
  const haps = pattern.query(new State(new TimeSpan(from, to), { _cps: cps }));
  return loadSounds(soundRequests(haps, getSound), onProgress);
}

const seen = new Set();

// The file a request fetches, as superdough's own cache keys it (sampler.mjs loadCache, fontloader bufferCache).
function loadKey({ type, value, data }) {
  if (type === 'soundfont') {
    const { note = 'c3', freq } = value;
    const midi = freq ? freqToMidi(freq) : typeof note === 'string' ? noteToMidi(note) : note;
    return `${data.fonts[getSoundIndex(value.n, data.fonts.length)]}:::${midi}`;
  }
  return getSampleInfo(value, type === 'sample' ? data.samples : data.tables).url;
}

// Loads sample, soundfont and wavetable requests (health.soundRequests), in parallel, through superdough's own
// loaders, so playback finds the same cached buffers. superdough exports no wavetable loader: onTriggerSynth,
// called once per new table with start time 0, loads the table and sends it to the worklet. Nothing is heard:
// on a running context the start time is past, so it logs "still loading" and returns before any connect
// (wavetable.mjs:254); on a suspended one it builds the voice but never connects it to the output. Its worklet
// node gets a finite end (duration 0, release >= 0.01 s), so the processor stops 0.5 s later (worklets.mjs:1350).
// A negative start time would leave `end` undefined and the processor running forever. "preload " in the label
// lets the meter tell the "still loading" log from a real late drop.
export async function loadSounds(requests, onProgress = () => {}) {
  const t0 = performance.now();
  const ctx = getAudioContext();
  let done = 0;
  let failed = 0;
  let fonts = 0;
  const isNew = requests.map((r) => {
    let key;
    try {
      key = `${r.type}|${loadKey(r)}`;
    } catch {
      return true; // an unreadable request is not counted; its load below throws the same error and is named in `failed`
    }
    if (seen.has(key)) return false;
    seen.add(key);
    if (r.type === 'soundfont') fonts++;
    return true;
  });
  const results = await Promise.allSettled(
    requests.map(async ({ key, type, value, data }, i) => {
      try {
        if (type === 'sample') await getSampleBuffer(value, data.samples);
        else if (type === 'wavetable') {
          if (isNew[i]) await onTriggerSynth(0, { ...value, s: `preload ${key}`, duration: 0 }, () => {}, data.tables, 1, data.frameLen ?? 2048);
        } else await getFontBufferSource(data.fonts[getSoundIndex(value.n, data.fonts.length)], value, ctx);
      } catch (err) {
        failed++;
        throw err;
      } finally {
        onProgress(++done, requests.length, failed);
      }
    }),
  );
  const failedKeys = new Set(requests.filter((_, i) => results[i].status === 'rejected').map((r) => r.key));
  return {
    sounds: requests.length,
    fonts,
    failed: [...failedKeys],
    ms: performance.now() - t0,
  };
}
