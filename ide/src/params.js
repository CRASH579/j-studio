// Sound knobs: which settings a knob can turn, its range and its group. Groups come from the
// tags in Strudel's own reference (strudel/doc.json), so a setting Strudel adds later lands in a group by itself.
// Ranges: the prototype's table (ide/mock.html, `P`) for the common settings, else the range the reference
// states ("between 0 and 1"), else 0 to 1, widened to the values the reference's own examples use; always
// widened to include the value written in the code. Pure.
import { getControlName, isControlName } from '@strudel/core';
import { getDefaultValue } from 'superdough';
import docJson from '../../strudel/doc.json';

export const GROUPS = ['Source', 'Envelope', 'Filter', 'Drive', 'Space'];
const GROUP_OF_TAG = [
  ['filter', 'Filter'],
  ['distortion', 'Drive'],
  ['orbit', 'Space'],
  ['envelope', 'Envelope'],
];
// Not knobs: the sound's identity and its notes (shown as text), and the fader.
const NOT_KNOBS = new Set(['s', 'bank', 'note', 'n', 'freq', 'gain']);

const MOCK = {
  pan: { label: 'Pan', min: 0, max: 1, def: 0.5, bip: true },
  room: { label: 'Room', min: 0, max: 1, def: 0 },
  delay: { label: 'Delay', min: 0, max: 1, def: 0 },
  lpf: { label: 'Cutoff', min: 40, max: 16000, def: 16000, log: true },
  hpf: { label: 'Low cut', min: 20, max: 4000, def: 20, log: true },
  lpq: { label: 'Res', min: 0, max: 30, def: 1 },
  lpenv: { label: 'Env', min: 0, max: 8, def: 0 },
  attack: { label: 'Attack', min: 0, max: 4, def: 0, curve: 2 },
  decay: { label: 'Decay', min: 0, max: 4, def: 0, curve: 2 },
  sustain: { label: 'Sustain', min: 0, max: 1, def: 1 },
  release: { label: 'Release', min: 0, max: 6, def: 0, curve: 2 },
  distort: { label: 'Drive', min: 0, max: 2, def: 0 },
  roomsize: { label: 'Size', min: 0, max: 10, def: 2 },
  delaytime: { label: 'Time', min: 0, max: 1, def: 0.25 },
  delayfeedback: { label: 'Feedback', min: 0, max: 0.95, def: 0.5 },
  postgain: { label: 'Master', min: 0, max: 1.5, def: 1 },
};
const RANGES = Object.fromEntries(Object.entries(MOCK).map(([name, p]) => [getControlName(name), p]));
const MOCK_DEFAULTS = new Map(Object.entries(RANGES).map(([control, p]) => [control, p.def]));

// Strudel's control name -> its reference entry (an entry's name or any synonym may be the control).
const DOCS = new Map();
for (const doc of docJson.docs) {
  for (const name of [doc.name, ...(doc.synonyms ?? [])]) {
    if (isControlName(name) && !DOCS.has(getControlName(name))) DOCS.set(getControlName(name), doc);
  }
}

const text = (html = '') => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();

// The numbers the reference's examples give a setting, in order: `.bpf("<1000 2000 4000 8000>")` -> 1000, 2000,
// 4000, 8000. Only each value's first part counts (`0.65:0.25` -> 0.65), not `/4` or `*2` modifiers.
export function exampleNumbers(doc) {
  if (!doc) return [];
  const call = new RegExp(`\\.(?:${[doc.name, ...(doc.synonyms ?? [])].join('|')})\\(([^)]*)\\)`, 'g');
  const numbers = [];
  for (const example of doc.examples ?? []) {
    for (const [, arg] of example.matchAll(call)) {
      for (const token of arg.replace(/["'`]/g, ' ').split(/[\s<>[\]{},|]+/)) {
        const value = token.split(/[:/*!@?]/)[0];
        if (value !== '' && Number.isFinite(Number(value))) numbers.push(Number(value));
      }
    }
  }
  return numbers;
}

// "between 0 and 1", "most useful values are between 0 and 4000", "between 1 (…) to 16" -> [min, max]
export function statedRange(description) {
  const m = /(-?\d*\.?\d+)[^\d]*?\s(?:and|to|&)\s+(-?\d*\.?\d+)/.exec(text(description));
  return m && Number(m[2]) > Number(m[1]) ? [Number(m[1]), Number(m[2])] : null;
}

export function groupOf(doc) {
  const tags = doc?.tags ?? [];
  return GROUP_OF_TAG.find(([tag]) => tags.includes(tag))?.[1] ?? 'Source';
}

// Everything a knob needs to know about a setting, by any of its names (`lpf`, `cutoff`).
export function param(name) {
  const control = isControlName(name) ? getControlName(name) : name;
  const doc = DOCS.get(control);
  const stated = statedRange(doc?.params?.[0]?.description);
  const examples = exampleNumbers(doc);
  const base = RANGES[control] ?? {
    ...(stated ? { min: stated[0], max: stated[1], def: stated[0] } : { min: 0, max: 1, def: 0 }),
    ...(examples.length && { min: Math.min(stated?.[0] ?? 0, ...examples), max: Math.max(stated?.[1] ?? 1, ...examples) }),
  };
  const log = base.log ?? (base.max >= 1000 && base.min >= 0);
  return {
    control,
    label: base.label ?? name,
    min: log ? Math.max(base.min, base.max / 1000) : base.min,
    max: base.max,
    def: base.def,
    log,
    curve: base.curve ?? 1,
    bip: base.bip ?? false,
    group: groupOf(doc),
    doc: text(doc?.description).split('\n')[0],
  };
}

// Knob position 0..1 <-> value (the mock's toN / fromN).
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const toN = (v, p) =>
  clamp(p.log ? Math.log(Math.max(v, p.min) / p.min) / Math.log(p.max / p.min) : Math.pow(clamp((v - p.min) / (p.max - p.min), 0, 1), 1 / p.curve), 0, 1);
export const fromN = (n, p) => (p.log ? p.min * Math.pow(p.max / p.min, n) : p.min + (p.max - p.min) * Math.pow(n, p.curve));

// The knobs of a track: its controls with one argument (the last call of each), in groups. A knob whose
// argument is not a plain number is read-only (`fx` in the mock). The range includes the written value, so
// `.lpf(20000)` sits at the end of its knob instead of jumping to 16000 when touched.
export function knobsOf(track) {
  const seen = new Map();
  for (const call of track.calls) {
    if (call.control && !NOT_KNOBS.has(call.control) && call.args.length === 1) seen.set(call.control, call);
  }
  return [...seen.values()].map((call) => {
    const p = param(call.name);
    const value = call.args[0].number;
    if (value === null) return { name: call.name, call, ...p, value };
    return { name: call.name, call, ...p, value, min: Math.min(p.min, value), max: Math.max(p.max, value) };
  });
}

// The value a setting starts at when the + adds it: what superdough plays when it is absent
// (getDefaultValue, superdough.mjs:225), else the mock's default, else the first value the reference's own
// examples use (`bpf` 1000, `crush` 16, `coarse` 1), else the middle of its range. Never a value that silences
// the track, such as bpf(0), coarse(0) or crush(1).
export function startValue(name) {
  const p = param(name);
  const fallback = MOCK_DEFAULTS.get(p.control) ?? exampleNumbers(DOCS.get(p.control))[0] ?? (p.min + p.max) / 2;
  const value = getDefaultValue(p.control) ?? getDefaultValue(name) ?? fallback;
  return typeof value === 'number' ? value : fallback;
}

// Settings the + can add to a track: Strudel's superdough controls that take a number and are not on the line.
export function addable(track) {
  const on = new Set(track.calls.map((c) => c.control));
  const out = [];
  for (const [control, doc] of DOCS) {
    const tags = doc.tags ?? [];
    const numeric = doc.params?.[0]?.type?.names?.includes('number');
    if (!tags.includes('superdough') || tags.includes('superdirt') || !numeric || NOT_KNOBS.has(control) || on.has(control)) continue;
    out.push({ name: doc.name, ...param(doc.name) });
  }
  return out.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.name.localeCompare(b.name));
}
