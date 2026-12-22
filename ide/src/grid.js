// Steps and notes: what a track's mini-notation plays on the 1/16 grid, and the explicit mini-notation that
// plays a given grid; plus the data the Drum Rack and the piano roll draw. Pure.
import { noteToMidi } from '@strudel/core';
import { m } from '@strudel/mini';
import { computedBy } from './model.js';

export const STEPS = 16; // per bar (one cycle = one 4/4 bar)
export const SPAN = 32; // bars examined to find a loop: up to 16 bars, confirmed over two repeats
const NAMES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];
const EPS = 1e-9;
const LONG_LOOP = 'no repeating loop within 16 bars';

export const noteName = (midi) => NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
// A MIDI number, or NaN for something that is not a note ("h2"): Strudel's noteToMidi throws on those.
export function toMidi(value) {
  if (typeof value === 'number') return value;
  try {
    return noteToMidi(String(value));
  } catch {
    return Number.NaN;
  }
}
// A step's sound as written: `bd`, or `bd:3` (mini-notation plays ['bd', 3]).
const soundId = (value) => [value].flat().join(':');

// Onsets of a track's head mini-notation over cycles [0, cycles), with each event's range in the code.
export function headEvents(track, cycles = SPAN) {
  const { str } = track.head;
  return m(str.text, str.from - 1)
    .queryArc(0, cycles)
    .filter((hap) => hap.hasOnset())
    .map((hap) => ({
      begin: hap.whole.begin.valueOf(),
      end: hap.whole.end.valueOf(),
      value: hap.value,
      at: hap.context.locations?.[0] && { from: hap.context.locations[0].start, to: hap.context.locations[0].end },
    }));
}

// Onsets of a pattern (the playing code's) over [0, cycles), as headEvents gives them, without code ranges.
export function patternEvents(pattern, cycles = SPAN) {
  return pattern
    .queryArc(0, cycles)
    .filter((hap) => hap.hasOnset())
    .map((hap) => ({ begin: hap.whole.begin.valueOf(), end: hap.whole.end.valueOf(), value: hap.value, at: null }));
}

const onGrid = (time) => Math.abs(time * STEPS - Math.round(time * STEPS)) < EPS;

// How many bars the events take to repeat: the smallest n from 1 to 16 whose period holds across the observed bars
// (events must cover at least 2n bars, SPAN by default). null when no supported period matches.
export function loopBars(events, max = 16) {
  const keys = new Map();
  const key = (bar) => {
    if (!keys.has(bar)) {
      keys.set(
        bar,
        events
          .filter((e) => e.begin >= bar - EPS && e.begin < bar + 1 - EPS)
          .map((e) => `${(e.begin - bar).toFixed(6)}/${(e.end - e.begin).toFixed(6)}/${soundId(e.value)}`)
          .sort()
          .join(),
      );
    }
    return keys.get(bar);
  };
  for (let n = 1; n <= max; n++) {
    if ([...Array(SPAN).keys()].every((bar) => key(bar) === key(bar % n))) return n;
  }
  return null;
}

// Drum steps: one row per sound and, for each bar of the loop, 16 steps.
// Returns { rows: ['bd', 'hh'], bars, on: [bar][row][step] } or { reason } when an onset is off the grid.
export function drumGrid(events) {
  const bars = loopBars(events);
  if (!bars) return { reason: LONG_LOOP };
  const rows = [];
  const hits = new Set();
  for (const e of events) {
    if (e.begin >= bars - EPS) continue;
    if (!onGrid(e.begin)) return { reason: 'off the 16-step grid' };
    const id = soundId(e.value);
    if (!rows.includes(id)) rows.push(id);
    hits.add(`${id}@${Math.round(e.begin * STEPS)}`);
  }
  const on = Array.from({ length: bars }, (_, b) => rows.map((id) => Array.from({ length: STEPS }, (_, s) => hits.has(`${id}@${b * STEPS + s}`))));
  return { rows, bars, on };
}

// The explicit step string of one bar: `bd ~ [bd,hh] ~ …`, 16 steps.
export function stepString(rows, on) {
  return Array.from({ length: STEPS }, (_, s) => {
    const hits = rows.filter((_, r) => on[r][s]);
    return hits.length === 0 ? '~' : hits.length === 1 ? hits[0] : `[${hits.join(',')}]`;
  }).join(' ');
}

// The explicit drum mini-notation of a loop: one bar as 16 steps, several bars as `<[16 steps] …>`
// (a silent bar as `~`).
export function drumText(rows, barsOn) {
  if (barsOn.length === 1) return stepString(rows, barsOn[0]);
  const bar = (on) => (on.some((row) => row.some(Boolean)) ? `[${stepString(rows, on)}]` : '~');
  return `<${barsOn.map(bar).join(' ')}>`;
}

// Notes on the grid within `bars`: [{ step, length, midi, at }], or { reason } if a note is off the grid
// or is not a note.
export function gridNotes(events, bars) {
  const notes = [];
  for (const e of events) {
    if (e.begin >= bars - EPS) continue;
    if (!onGrid(e.begin) || !onGrid(e.end)) return { reason: 'off the 1/16 grid' };
    const midi = toMidi(e.value);
    if (!Number.isFinite(midi)) return { reason: `"${soundId(e.value)}" is not a note` };
    notes.push({ step: Math.round(e.begin * STEPS), length: Math.round((e.end - e.begin) * STEPS), midi, at: e.at });
  }
  return { notes };
}

// Steps in as few equal parts as say the same thing: `c2 _ _ _ ~ ~ ~ ~` -> `c2 ~`. A part of k steps holds
// one note (`c2`, then `_`), a held note (`_`) or a rest (`~`).
export function compactSteps(steps) {
  for (let k = 1; k <= steps.length; k++) {
    if (steps.length % k) continue;
    const size = steps.length / k;
    const parts = Array.from({ length: k }, (_, i) => steps.slice(i * size, (i + 1) * size));
    if (parts.every(([first, ...rest]) => rest.every((x) => x === (first === '~' ? '~' : '_')))) return parts.map((p) => p[0]).join(' ');
  }
  return steps.join(' ');
}
export const compactBar = compactSteps;

// Explicit mini-notation for notes on the grid over `bars` bars. Overlapping notes go into parallel lanes joined
// with `,`; a held note continues with `_`. Each bar is written as compactly as it stays exact and several bars
// alternate with `<…>`; when a note is held across a bar line, the whole loop is one sequence slowed to its
// length (`[… ]/2`), so the held length is kept.
export function notesToMini(notes, bars) {
  const total = bars * STEPS;
  const lanes = [];
  const sorted = [...notes].sort((a, b) => a.step - b.step || a.midi - b.midi);
  let crosses = false;
  for (const note of sorted) {
    const length = Math.max(1, Math.min(note.length, total - note.step));
    if (Math.floor(note.step / STEPS) !== Math.floor((note.step + length - 1) / STEPS)) crosses = true;
    let lane = lanes.find((l) => l.free <= note.step);
    if (!lane) lanes.push((lane = { free: 0, steps: Array(total).fill('~') }));
    lane.steps[note.step] = noteName(note.midi);
    for (let k = 1; k < length; k++) lane.steps[note.step + k] = '_';
    lane.free = note.step + length;
  }
  if (lanes.length === 0) return '~';
  const laneMini = (steps) => {
    if (bars === 1) return compactSteps(steps);
    if (crosses) return `[${compactSteps(steps)}]/${bars}`;
    const bar = (b) => compactSteps(steps.slice(b * STEPS, (b + 1) * STEPS));
    return `<${Array.from({ length: bars }, (_, b) => (bar(b).includes(' ') ? `[${bar(b)}]` : bar(b))).join(' ')}>`;
  };
  return lanes.map((l) => laneMini(l.steps)).join(', ');
}

// Notes a pattern plays (the evaluated track, for computed notes) over `bars`, snapped to the grid.
export function patternNotes(pattern, bars) {
  const notes = [];
  for (const hap of pattern.queryArc(0, bars)) {
    if (!hap.hasOnset() || hap.value?.note === undefined) continue;
    const midi = Math.round(toMidi(hap.value.note));
    if (!Number.isFinite(midi)) continue;
    const step = Math.round(hap.whole.begin.valueOf() * STEPS);
    const length = Math.max(1, Math.round(hap.whole.end.valueOf() * STEPS) - step);
    if (step < bars * STEPS) notes.push({ step, length, midi, at: null });
  }
  return notes;
}

// ---- what the Drum Rack draws ----

// A drum track's rows in bar `bar` of its loop. From its code when the steps are written out (editable), else
// from what the playing pattern plays (read-only). `extra` adds rows the user chose that have no steps yet.
// Returns { rows, bars, on (this bar), all (every bar), editable, reason, snaps (steps drawn moved to the
// grid, which Make editable would write) }.
export function rackRows(track, bar, extra, patterns) {
  const why = computedBy(track);
  let grid = why ? null : drumGrid(headEvents(track));
  const editable = Boolean(grid?.rows);
  const reason = why ?? grid?.reason ?? null;
  let snaps = false;
  if (!editable) {
    const pattern = patterns.get(track.name);
    const events = pattern ? patternEvents(pattern) : [];
    snaps = offGrid(events);
    grid = drumGrid(snapped(events));
    if (!grid.rows || reason === LONG_LOOP) return { rows: [], bars: 1, on: [], all: [[]], editable: false, reason: LONG_LOOP, snaps: false };
  }
  const rows = [...grid.rows];
  const all = grid.on.map((bar) => bar.map((row) => [...row]));
  if (editable) {
    for (const id of extra ?? []) {
      if (rows.includes(id)) continue;
      rows.push(id);
      for (const b of all) b.push(Array(STEPS).fill(false));
    }
  }
  return { rows, bars: grid.bars, on: all[((bar % grid.bars) + grid.bars) % grid.bars], all, editable, reason, snaps };
}

const offGrid = (events) => events.some((e) => !onGrid(e.begin) || !onGrid(e.end));

// Events moved to the nearest 1/16 step, for drawing (and making editable) computed drums.
function snapped(events) {
  return events.map((e) => ({ ...e, begin: Math.round(e.begin * STEPS) / STEPS, value: drumId(e.value) }));
}
const drumId = (value) => (typeof value === 'object' && value !== null ? (value.n ? `${value.s}:${value.n}` : value.s) : value);

// ---- what the piano roll draws ----

// The notes of a melodic track: { notes, bars (the loop), shown (bars drawn, at least 2), editable, lock,
// labels (chord symbols per bar for a chord() head), snaps (Make editable moves notes to the 1/16 grid) }.
// `lock` names what computes the notes, or why written notes cannot be edited on the grid.
export function rollData(track, patterns) {
  const lock = computedBy(track);
  const labels = chordLabels(track);
  const longLoop = { notes: [], bars: 1, shown: 2, editable: false, lock: LONG_LOOP, labels, snaps: false };
  if (!lock && track.head.fn === 'note') {
    const events = headEvents(track);
    const bars = loopBars(events);
    if (!bars) return longLoop;
    const shown = Math.max(2, bars);
    const grid = gridNotes(events, bars);
    if (grid.notes) return { notes: grid.notes, bars, shown, editable: true, lock: null, labels, snaps: false };
    const asWritten = events
      .filter((e) => e.begin < bars)
      .map((e) => ({ step: e.begin * STEPS, length: (e.end - e.begin) * STEPS, midi: toMidi(e.value), at: e.at }));
    return { notes: asWritten, bars, shown, editable: false, lock: grid.reason, labels, snaps: offGrid(events) };
  }
  const pattern = patterns.get(track.name);
  if (!pattern) return { notes: [], bars: 1, shown: 2, editable: false, lock, labels, snaps: false };
  const events = patternEvents(pattern).map((e) => ({ ...e, value: e.value.note ?? e.value.n }));
  const bars = loopBars(events);
  if (!bars) return longLoop;
  const snaps = offGrid(events.filter((e) => e.begin < bars));
  return { notes: patternNotes(pattern, bars), bars, shown: Math.max(2, bars), editable: false, lock, labels, snaps };
}

// The notes Make editable writes, on the grid, or null when there are none it can write (nothing has played
// yet, or a word is not a note).
export function editableNotes(data) {
  const notes = data.notes.map((n) => {
    const step = Math.round(n.step);
    return { step, length: Math.max(1, Math.round(n.step + n.length) - step), midi: n.midi }; // ends snap too: no gaps
  });
  return notes.length && notes.every((n) => Number.isFinite(n.midi)) ? notes : null;
}

// The chord symbols each bar of a `chord("…")` head plays (the mock's ruler labels); empty for other heads.
function chordLabels(track) {
  if (track.head.fn !== 'chord' || !track.head.str) return [];
  try {
    const events = headEvents(track);
    const bars = loopBars(events);
    if (!bars) return [];
    return Array.from({ length: Math.max(2, bars) }, (_, b) =>
      events.filter((e) => e.begin >= b % bars && e.begin < (b % bars) + 1).map((e) => soundId(e.value)).join(' '),
    );
  } catch {
    return [];
  }
}

// How a drag of note `i` up or down rewrites the code: the one atom that wrote it, when that atom plays only
// this note in the loop ('atom'); else every note is written out again ('rewrite'), e.g. for `c2*4` or `c2!4`.
export function noteEditKind(notes, i) {
  const at = notes[i]?.at;
  if (!at) return 'rewrite';
  return notes.filter((n) => n.at && n.at.from === at.from && n.at.to === at.to).length === 1 ? 'atom' : 'rewrite';
}
