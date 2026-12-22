// What a panel does to the code: each function returns CodeMirror change specs on exact ranges of the
// current code (from the model), so the edit lands in the same undo history as typing. Pure.
import { insertPoint, lastCall } from './model.js';

// Numbers the way Strudel songs write them: `.8`, `600`, `16000` -> `16000`, `12345` -> `12350`.
export function formatNumber(value, { max = 1 } = {}) {
  const text = max > 100 ? String(value >= 1000 ? Math.round(value / 10) * 10 : Math.round(value)) : String(Math.round(value * 100) / 100);
  return text.replace(/^(-?)0\./, '$1.');
}

// Sets a control to a number: rewrites the line's own number, or adds `.name(value)` where it belongs
// (mixer order). A shared call from a variation constant is never written into: a plain number is overridden
// by a new call on the track's own line (the later call wins). Null when the argument is computed: read-only.
export function setControl(track, name, value, range) {
  const text = formatNumber(value, range);
  const call = lastCall(track, name);
  const add = { from: insertPoint(track, name), insert: `.${name}(${text})` };
  if (!call) return add;
  const arg = call.args.length === 1 ? call.args[0] : null;
  if (arg?.number == null) return null;
  return call.shared ? add : { from: arg.from, to: arg.to, insert: text };
}

// Mute is the `_` prefix on the track's name.
export const toggleMute = (track) => ({
  from: track.label.from,
  to: track.label.to,
  insert: track.muted ? track.name : `_${track.name}`,
});

// Tempo is `setcpm(bpm/4)`: one cycle is one 4/4 bar. Null when the song's tempo is
// written another way (setcps, a computed argument): the tempo box is read-only, never a second tempo line.
export function setTempo(song, bpm) {
  if (song.fixedTempo) return null;
  const text = String(Math.round(bpm));
  if (song.bpm) return { from: song.bpm.from, to: song.bpm.to, insert: text };
  return { from: song.insert.tempo, insert: `setcpm(${text}/4)\n` };
}

// Replaces the head's mini-notation (a step string, or notes) with `text`.
export const setHead = (track, text) => ({ from: track.head.str.from, to: track.head.str.to, insert: text });

// Sets a sound's string setting (`.s("square")`, `.bank("RolandTR808")`): rewrites its string, or adds the call
// before the mixer calls. Null when its argument is not a plain string.
export function setString(track, name, value) {
  const call = lastCall(track, name);
  if (!call || call.shared) return { from: insertPoint(track, name), insert: `.${name}(${JSON.stringify(value)})` };
  const arg = call.args.length === 1 ? call.args[0] : null;
  return arg?.str ? { from: arg.str.from, to: arg.str.to, insert: value } : null;
}

// Make editable: the line plays its notes (or drum steps) written out, as
// `note("…")` (or `s("…")`), keeping the calls that only shape the sound and dropping the ones that computed
// them (their effect is now in what is written). Null when there is nothing to write: never `note("~")`.
export function makeEditable(track, text, fn = 'note') {
  if (!text || text === '~') return null;
  const changes = [{ from: track.head.from, to: track.head.to, insert: `${fn}("${text}")` }];
  for (const call of track.calls) {
    if (!call.control || ['note', 'n', 'freq'].includes(call.control)) changes.push({ from: call.from, to: call.to, insert: '' });
  }
  return changes;
}

// Replaces one atom of the mini-notation (a note dragged up or down keeps the rest as written).
export const setAtom = (at, text) => ({ from: at.from, to: at.to, insert: text });

// The first free name `base` + suffix: suffixes are tried in order. A name the panels make never starts with a
// capital S: Strudel solos such labels (core/repl.mjs:257), so `Snare` gives `snareRec1`.
export function freeName(song, base, suffixes) {
  const taken = new Set([...Object.keys(song.consts), ...song.tracks.map((t) => t.name)]);
  const stem = base.replace(/^S/, 's');
  for (const s of suffixes) if (!taken.has(`${stem}${s}`)) return `${stem}${s}`;
  throw new Error(`no free name for ${base}`);
}
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const NUMBERS = Array.from({ length: 999 }, (_, i) => i + 1);

// Recording: the notes become a new variation `const bassRec1 = note("…")`
// above the tracks and the line plays it. The loop it replaces is kept as a variation too (`const bassA = …`)
// when it was written inline, so the existing loop never changes. Returns { name, changes }.
export function recordVariation(song, code, track, notesText) {
  const name = freeName(song, `${track.name}Rec`, NUMBERS);
  const lines = [];
  const changes = [];
  if (track.ref) {
    const variation = song.consts[track.ref.name];
    const calls = code.slice(variation.head.to, variation.end); // the variation's own sound calls
    lines.push(`const ${name} = note("${notesText}")${calls}`);
    changes.push({ from: track.ref.from, to: track.ref.to, insert: name });
  } else {
    const keep = freeName(song, track.name, LETTERS);
    lines.push(`const ${keep} = ${code.slice(track.head.from, track.head.to)}`);
    lines.push(`const ${name} = note("${notesText}")`);
    changes.push({ from: track.head.from, to: track.head.to, insert: name });
  }
  changes.unshift({ from: song.insert.variation, insert: `${lines.join('\n')}\n` });
  return { name, changes };
}
