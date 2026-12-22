// The piano roll: written-out notes are editable both ways (drag, add, delete rewrite
// `note("…")`); computed notes (voicings, scales, randomness) show what plays, read-only, until Make editable
// writes them out. At least two bars are drawn, a shorter loop repeated dimmer, with a chord() head's chord
// symbols in the ruler. Drawing follows the mock's rollHTML.
import { startDrag } from './drag.js';
import { setAtom, setHead } from './edits.js';
import { STEPS, noteEditKind, noteName, notesToMini, rollData } from './grid.js';
import { trackPatterns } from './live.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const BLACK = [1, 3, 6, 8, 10];

export const rollOf = (track) => rollData(track, trackPatterns());

export function rollHTML(track, data, range) {
  const { notes, bars, shown, editable, labels } = data;
  const [lo, hi] = range;
  const rows = hi - lo + 1;
  const total = shown * STEPS;
  let ruler = '';
  let keys = '';
  let grid = '';
  for (let b = 0; b < shown; b++) ruler += `<span style="left:${(b / shown) * 100}%">${b + 1}${labels[b] ? `<em>${esc(labels[b])}</em>` : ''}</span>`;
  for (let m = hi; m >= lo; m--) {
    const top = ((hi - m) / rows) * 100;
    const black = BLACK.includes(((m % 12) + 12) % 12);
    keys += `<i class="${black ? 'k-b' : ''}" style="top:${top}%;height:${100 / rows}%">${m % 12 === 0 ? noteName(m).toUpperCase() : ''}</i>`;
    if (black) grid += `<i class="r-row" style="top:${top}%;height:${100 / rows}%"></i>`;
    if (m % 12 === 0) grid += `<i class="r-c" style="top:${top + 100 / rows}%"></i>`;
  }
  for (let k = 0; k < total; k += 4) grid += `<i class="r-vl${k % STEPS === 0 ? ' bar' : ''}" style="left:${(k / total) * 100}%"></i>`;
  for (let rep = 0; rep * bars < shown; rep++) {
    notes.forEach((n, i) => {
      const step = n.step + rep * bars * STEPS;
      if (!Number.isFinite(n.midi) || step >= total) return;
      grid += `<div class="nt${editable ? '' : ' ro'}${rep ? ' rep' : ''}" data-i="${i}" style="left:${(step / total) * 100}%;width:calc(${(n.length / total) * 100}% - 1px);top:${((hi - n.midi) / rows) * 100}%;height:${100 / rows}%">${noteName(n.midi)}</div>`;
    });
  }
  return `<div class="roll${editable ? '' : ' ro'}${rows > 22 ? ' dense' : ''}" data-t="${esc(track.name)}" data-lo="${lo}" data-hi="${hi}" data-bars="${shown}" style="--tc:${track.color}">
    <div class="r-corner"></div><div class="r-ruler">${ruler}</div><div class="r-keys">${keys}</div><div class="r-grid">${grid}<i class="r-ph"></i></div></div>`;
}

// The visible pitch range: the notes with 3 semitones around them, at least 16 rows; it only widens while
// the same track is shown, so dragging a note does not make the rows jump.
export function rollRange(data, previous) {
  const midis = data.notes.map((n) => n.midi).filter(Number.isFinite);
  if (!midis.length) return previous ?? [48, 64];
  const lo0 = Math.min(...midis);
  const hi0 = Math.max(...midis);
  if (previous && lo0 >= previous[0] && hi0 <= previous[1]) return previous;
  const lo = lo0 - 3;
  return [lo, Math.max(hi0 + 3, lo + 15)];
}

// Drag a note (up/down keeps the notation when its atom plays only that note, else the notes are written out
// again), click empty grid to add a note and drag it, double-click a note to delete it. Each gesture is one undo
// step. `track()` is the shown track now.
export function bindRoll(root, { engine, track }) {
  root.addEventListener('pointerdown', (e) => {
    const roll = e.target.closest('.roll');
    if (!roll || roll.classList.contains('ro') || !e.target.closest('.r-grid') || e.button !== 0 || engine.stale) return;
    const r = roll.querySelector('.r-grid').getBoundingClientRect();
    const lo = +roll.dataset.lo;
    const hi = +roll.dataset.hi;
    const rowH = r.height / (hi - lo + 1);
    const stepW = r.width / (+roll.dataset.bars * STEPS);
    const data = rollOf(track());
    const loop = data.bars * STEPS;
    const el = e.target.closest('.nt');
    const pressed = el
      ? data.notes[+el.dataset.i]
      : { step: Math.floor((e.clientX - r.left) / stepW) % loop, midi: clamp(hi - Math.floor((e.clientY - r.top) / rowH), lo, hi), length: 2 };
    const start = { step: pressed.step, midi: pressed.midi };
    let cur = { ...start };
    const rewrite = (edit, notes, t0) => edit(setHead(track(), notesToMini(notes, data.bars)), { t0 });
    const edit = startDrag(e, engine, (ev, edit) => {
      const now = rollOf(track());
      const i = now.notes.findIndex((n) => n.step === cur.step && n.midi === cur.midi);
      if (i < 0) return;
      const midi = clamp(start.midi + Math.round((e.clientY - ev.clientY) / rowH), lo, hi);
      const step = clamp(start.step + Math.round((ev.clientX - e.clientX) / stepW), 0, loop - 1);
      if (midi === cur.midi && step === cur.step) return;
      const written =
        step === cur.step && noteEditKind(now.notes, i) === 'atom'
          ? edit(setAtom(now.notes[i].at, noteName(midi)), { t0: ev.timeStamp })
          : rewrite(edit, now.notes.map((n, k) => (k === i ? { ...n, step, midi } : n)), ev.timeStamp);
      if (written) cur = { step, midi };
    });
    if (!el) rewrite(edit, [...data.notes, pressed], e.timeStamp); // the new note, then the drag moves it
  });

  root.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.roll:not(.ro) .nt');
    if (!el || engine.stale) return;
    const data = rollOf(track());
    engine.edit(setHead(track(), notesToMini(data.notes.filter((_, k) => k !== +el.dataset.i), data.bars)), { t0: e.timeStamp });
  });
}
