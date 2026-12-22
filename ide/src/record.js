// Recording: notes played on Keys over the looping song, snapped to 1/16, over whole bars,
// and REC's timing. Positions are heard cycles (one cycle = one bar). Pure.
import { STEPS } from './grid.js';

// The bar line REC means when pressed at `heard`: the one just passed if it was less than one step ago (a
// slightly late press), else the next one.
export const barLine = (heard) => (heard - Math.floor(heard) < 1 / STEPS ? Math.floor(heard) : Math.ceil(heard));

// WebKit timers can wake before the audio clock reaches the bar, especially in a covered window.
export function atBar(bar, heardCycle, cps, reached) {
  let timer;
  function check() {
    const heard = heardCycle();
    if (heard === null) return;
    if (heard >= bar) reached();
    else timer = setTimeout(check, Math.max(8, Math.ceil((bar - heard) * 1000 / cps())));
  }
  check();
  return () => clearTimeout(timer);
}

// REC pressed. `rec` is { mode: 'off' | 'armed' | 'recording' | 'stopping', start, stop, target }; `heard` is
// null when stopped. From stopped REC arms (recording starts with playback, at bar 1); while playing it records
// from a bar line; pressed again while recording it stops at a bar line, at least one bar after the start.
// `target` is the track recorded into, fixed when REC starts.
export function recPress(rec, heard, target) {
  switch (rec.mode) {
    case 'off':
      return heard === null ? { mode: 'armed', target } : { mode: 'recording', start: barLine(heard), target };
    case 'armed':
      return { mode: 'off' };
    case 'recording':
      return { ...rec, mode: 'stopping', stop: Math.max(rec.start + 1, barLine(heard)) };
    default:
      return rec;
  }
}

// Playback started: an armed REC records from bar 1.
export const recStarted = (rec) => (rec.mode === 'armed' ? { ...rec, mode: 'recording', start: 0 } : rec);

// Playback stopped at `lastHeard`: a running take ends at that bar line (rounded up to whole bars).
export function recStopped(rec, lastHeard) {
  if (rec.mode === 'recording') return { ...rec, mode: 'finish', stop: Math.max(rec.start + 1, barLine(lastHeard)) };
  if (rec.mode === 'stopping') return { ...rec, mode: 'finish' };
  return rec.mode === 'armed' ? rec : { mode: 'off' };
}

export function createRecorder() {
  let start = null; // the bar the take starts on
  const held = new Map(); // midi -> step it started on
  const notes = [];
  const step = (cycle) => Math.round((cycle - start) * STEPS);
  return {
    get recording() {
      return start !== null;
    },
    start(bar) {
      start = bar;
      held.clear();
      notes.length = 0;
    },
    noteOn(midi, cycle) {
      if (start === null || cycle < start - 0.5 / STEPS) return; // a note half a step early still counts
      held.set(midi, Math.max(0, step(cycle)));
    },
    noteOff(midi, cycle) {
      if (start === null || !held.has(midi)) return;
      const from = held.get(midi);
      held.delete(midi);
      notes.push({ step: from, length: Math.max(1, step(cycle) - from), midi });
    },
    // Ends the take at bar line `end`. Returns { notes, bars } laid out for a loop that starts at cycle 0:
    // a note played just before the end wraps to the first step, held notes keep their length across bar lines
    // (cut at the loop's end), and a take started on bar 5 of a 2-bar loop is turned so that bar 5 plays on
    // the loop's second bar, as it did while recording.
    stop(end) {
      for (const midi of [...held.keys()]) this.noteOff(midi, end);
      const bars = Math.max(1, end - start);
      const total = bars * STEPS;
      const turn = (((start % bars) + bars) % bars) * STEPS;
      const laid = notes.map((n) => {
        const wrapped = n.step >= total ? n.step - total : n.step;
        const at = (wrapped + turn) % total;
        return { step: at, length: Math.min(n.length, total - at), midi: n.midi };
      });
      start = null;
      return { notes: laid.sort((a, b) => a.step - b.step || a.midi - b.midi), bars };
    },
  };
}
