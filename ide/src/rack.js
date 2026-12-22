// The Drum Rack: every drum track as rows of 16 steps. Editing a step rewrites the
// track's mini-notation as explicit steps (`<[16 steps] …>` for a loop of several bars); typed edits redraw the
// grid. A track whose steps are computed shows what plays, read-only, with the reason by the lock; Make
// editable writes those steps out. Painting across steps is one undo step.
import { getSound, soundMap } from '@strudel/webaudio';
import { startDrag } from './drag.js';
import { setHead } from './edits.js';
import { fuzzyFilter } from './fuzzy.js';
import { STEPS, drumText, rackRows } from './grid.js';
import { trackPatterns } from './live.js';
import { GAIN, gainOf, isDrumTrack, trackSounds } from './model.js';
import { openPicker } from './picker.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export const drumTracks = (model) => model.tracks.filter((t) => isDrumTrack(t, getSound));
export const rackOf = (track, bar, extraRows) => rackRows(track, bar, extraRows.get(track.name), trackPatterns());

// The rack: a head with the steps (and bar buttons when a loop is longer than one bar), then each drum track's
// rows in `bar`, the selected track's first.
export function rackHTML(model, selected, bar, extraRows) {
  const racks = drumTracks(model).map((t) => ({ t, r: rackOf(t, bar, extraRows) }));
  const bars = Math.max(1, ...racks.map(({ r }) => r.bars));
  const barButtons = bars > 1 ? Array.from({ length: bars }, (_, b) => `<button class="${b === bar % bars ? 'on' : ''}" data-act="bar" data-b="${b}">${b + 1}</button>`).join('') : '';
  const head = `<div class="rk-row rk-head"><span class="rk-bars">${barButtons}</span><div class="steps">${Array.from({ length: STEPS }, (_, k) => `<span data-s="${k}">${k % 4 === 0 ? k / 4 + 1 : ''}</span>`).join('')}</div><span class="cap">Vol</span></div>`;
  const rows = racks.map(({ t, r }) => {
    const g = gainOf(t);
    return (
      r.rows
        .map(
          (id, k) => `<div class="rk-row${k === 0 ? ' g0' : ''}${t.name === selected ? ' sel' : ''}${t.muted ? ' mute' : ''}" data-t="${esc(t.name)}" data-r="${esc(id)}" style="--tc:${t.color}">
        <div class="rk-lab" data-act="select"><i class="chip"></i><b>${esc(id)}</b>${k === 0 ? `<small>${esc(t.name)}</small>` : ''}</div>
        <div class="steps">${r.on[k].map((on, s) => `<button class="st${s % 4 === 0 ? ' b' : ''}${on ? ' on' : ''}${r.editable ? '' : ' ro'}" data-s="${s}" aria-label="${esc(t.name)} ${esc(id)} step ${s + 1}" aria-pressed="${on}" ${r.editable ? '' : 'disabled'}></button>`).join('')}</div>
        <div class="rk-vol">${k === 0 ? `<div class="hf${g.written ? '' : ' def'}${g.editable ? '' : ' ro'}" data-t="${esc(t.name)}"><i style="width:${(Math.min(g.value, GAIN.max) / GAIN.max) * 100}%"></i></div>` : ''}</div></div>`,
        )
        .join('') + (r.editable ? `<div class="rk-row rk-add" data-t="${esc(t.name)}" style="--tc:${t.color}"><button class="rk-lab" aria-label="Add a sound to ${esc(t.name)}" data-act="add-row">+</button></div>` : '')
    );
  });
  return `<div class="rack">${head}${rows.join('')}</div>`;
}

// Sounds a row can be added for: the track bank's sounds, from Strudel's sound map.
function bankSounds(track) {
  const { bank } = trackSounds(track);
  const prefix = bank ? `${bank.toLowerCase()}_` : null;
  return Object.keys(soundMap.get())
    .filter((key) => (prefix ? key.startsWith(prefix) : !key.includes('_') && getSound(key)?.data?.tag === 'drum-machines'))
    .map((key) => (prefix ? key.slice(prefix.length) : key))
    .sort();
}

export function bindRack(root, { engine, bar, setBar, extraRows, onSelect, rerender }) {
  const trackNamed = (name) => engine.model.tracks.find((t) => t.name === name);
  // Sets one step of the shown bar; `edit` is the paint drag's.
  const paint = (edit, name, id, step, want, t0) => {
    const track = trackNamed(name);
    const r = track && rackOf(track, bar(), extraRows);
    const row = r ? r.rows.indexOf(id) : -1;
    if (!r?.editable || row < 0 || r.on[row][step] === want) return;
    r.on[row][step] = want; // r.on is this bar of r.all
    edit(setHead(track, drumText(r.rows, r.all)), { t0 });
  };
  root.addEventListener('pointerdown', (e) => {
    const st = e.target.closest('.st');
    if (!st || st.classList.contains('ro') || e.button !== 0 || engine.stale) return;
    const row = st.closest('.rk-row');
    const { t: name, r: id } = row.dataset;
    const want = !st.classList.contains('on');
    onSelect(name);
    const edit = startDrag(
      e,
      engine,
      (ev, edit) => {
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.st');
        const r = over?.closest('.rk-row');
        if (r && r.dataset.t === name && r.dataset.r === id) paint(edit, name, id, +over.dataset.s, want, ev.timeStamp);
      },
      null,
    );
    paint(edit, name, id, +st.dataset.s, want, e.timeStamp);
  });
  root.addEventListener('click', (e) => {
    const step = e.target.closest('.st');
    if (e.detail === 0 && step && !engine.stale) {
      const row = step.closest('.rk-row').dataset;
      paint(engine.edit, row.t, row.r, +step.dataset.s, !step.classList.contains('on'), e.timeStamp);
      return;
    }

    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'select') onSelect(act.closest('.rk-row').dataset.t);
    else if (act.dataset.act === 'bar') setBar(+act.dataset.b);
    else if (act.dataset.act === 'add-row') {
      const name = act.closest('.rk-row').dataset.t;
      const track = trackNamed(name);
      const have = rackOf(track, bar(), extraRows).rows;
      openPicker({
        rows: (q) =>
          fuzzyFilter(q, bankSounds(track).filter((s) => !have.includes(s))).map((s) => ({
            label: s,
            run: () => {
              extraRows.set(name, [...(extraRows.get(name) ?? []), s]);
              rerender();
            },
          })),
      });
    }
  });
}
