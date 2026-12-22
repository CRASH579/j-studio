// The Tracks panel: one row per named line with its colour, name, M/S, fader, meter and
// activity lane. M toggles the `_` prefix in the code; S is never saved; the fader writes `.gain(…)`.
// A label Strudel solos (it starts with "S", core/repl.mjs:257) shows S lit and fixed: the code decides it.
import { startDrag } from './drag.js';
import { formatNumber, setControl, toggleMute } from './edits.js';
import { soloed, trackPatterns } from './live.js';
import { GAIN, gainOf } from './model.js';
import { audible, laneCells, soloLit } from './playing.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// The gain a fader drag gives: the start position `n0` (0-1) moved by `dx` pixels over a fader `width` pixels
// wide. null when the fader has no width or the move is not a number: nothing is written then.
export function faderValue(n0, dx, width, fine = false) {
  if (!(width > 0) || !Number.isFinite(dx)) return null;
  return clamp(n0 + (dx / width) * (fine ? 0.2 : 1), 0, 1) * GAIN.max;
}

// Horizontal gain faders (`.hf[data-t]`) inside `root`: the Tracks panel and the Drum Rack's Vol column.
// Hovering one highlights its number in the code; leaving it clears only its own highlight.
export function bindFaders(root, { engine, track, onSelect }) {
  root.addEventListener('pointerdown', (e) => {
    const fader = e.target.closest('.hf[data-t]');
    if (!fader || e.button !== 0 || engine.stale) return;
    const name = fader.dataset.t;
    const g = gainOf(track(name));
    if (!g.editable) return;
    // Measure first: selecting re-renders the panel and detaches this fader (its width would read 0).
    const width = fader.getBoundingClientRect().width;
    const x0 = e.clientX;
    const n0 = clamp(g.value / GAIN.max, 0, 1);
    onSelect?.(name);
    startDrag(
      e,
      engine,
      (ev, edit) => {
        const value = faderValue(n0, ev.clientX - x0, width, ev.shiftKey);
        if (value === null) return;
        const now = gainOf(track(name));
        if (formatNumber(value) !== formatNumber(now.value) || !now.written) {
          edit(setControl(track(name), 'gain', value, GAIN), { t0: ev.timeStamp });
        }
      },
      'x',
    );
  });
  root.addEventListener('pointerover', (e) => {
    const fader = e.target.closest('.hf[data-t]');
    const t = fader && track(fader.dataset.t);
    if (t) engine.setHover(gainOf(t).arg);
  });
  root.addEventListener('pointerout', (e) => {
    if (e.target.closest('.hf[data-t]') && !e.relatedTarget?.closest?.('.hf[data-t]')) engine.setHover(null);
  });
}

export function createTracks({ engine, onSelect }) {
  const root = $('tracks');
  let model = { tracks: [] };
  let selected = null;
  let view = { model, trackOf: (t) => t }; // what plays; by default the rows
  const level = new Map();
  let laneBar = -1;
  let laneStep = -1;

  const track = (name) => model.tracks.find((t) => t.name === name);

  function render(next, playingView) {
    model = next;
    view = playingView ?? { model: next, trackOf: (t) => t };
    if (!track(selected) && model.tracks[0]) select(model.tracks[0].name);
    $('tcount').textContent = model.tracks.length || '';
    root.innerHTML = model.tracks
      .map((t) => {
        const g = gainOf(t);
        const silent = !t.muted && !audible(view.trackOf(t), view.model);
        const solo = soloLit(t, view) ? ' on' : '';
        return `<div class="trk${t.name === selected ? ' sel' : ''}${t.muted ? ' mute' : ''}${silent ? ' silent' : ''}" data-t="${esc(t.name)}" style="--tc:${t.color}">
  <i class="chip"></i><span class="tn">${esc(t.name)}</span><span class="tv">${formatNumber(g.value)}</span>
  <button class="mb${t.muted ? ' on' : ''}" data-act="mute" title="Mute  M">M</button>
  <button class="sb${solo}" data-act="solo"${t.codeSolo ? ' disabled' : ''} title="Solo  S">S</button>
  <div class="lane">${'<i></i>'.repeat(16)}</div>
  <div class="hf${g.written ? '' : ' def'}${g.editable ? '' : ' ro'}" data-t="${esc(t.name)}" title=".gain(${g.arg ? esc(g.arg.text) : ''})"><i style="width:${(clamp(g.value, GAIN.min, GAIN.max) / GAIN.max) * 100}%"></i></div>
  <div class="vm"><i></i></div></div>`;
      })
      .join('');
    laneBar = -1;
  }

  function select(name) {
    if (selected === name) return;
    selected = name;
    root.querySelectorAll('.trk').forEach((row) => row.classList.toggle('sel', row.dataset.t === name));
    onSelect?.(name);
  }

  function mute(name, t0) {
    const t = track(name);
    if (t) engine.edit(toggleMute(t), { t0 });
  }

  function toggleSolo(name) {
    const p = view.trackOf(track(name)); // solo filters by the playing code's names
    if (!p || p.codeSolo) return;
    soloed.has(p.name) ? soloed.delete(p.name) : soloed.add(p.name); // heard on the next tick: a query-time filter
    render(model, view);
  }

  root.addEventListener('click', (e) => {
    const row = e.target.closest('.trk');
    if (!row || engine.stale) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    select(row.dataset.t);
    if (act === 'mute') mute(row.dataset.t, e.timeStamp);
    if (act === 'solo') toggleSolo(row.dataset.t);
  });

  bindFaders(root, { engine, track, onSelect: select });

  root.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return; // ⌘S saves, ⌘M minimises: not the panel's
    const i = model.tracks.findIndex((t) => t.name === selected);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = model.tracks[clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, model.tracks.length - 1)];
      if (next) select(next.name);
    } else if (e.key.toLowerCase() === 'm' && selected && !engine.stale) {
      if (!e.repeat) mute(selected, e.timeStamp);
    } else if (e.key.toLowerCase() === 's' && selected) {
      if (!e.repeat) toggleSolo(selected);
    } else return;
    e.preventDefault();
  });

  // Once per frame: lanes for the heard bar, the step under the playhead, meters from onsets.
  // `playingView` ({ model, trackOf(row's track) }) names what plays: the playing code's tracks, which differ from
  // the rows while typing is not applied. By default the rows are what plays.
  function frame(dtMs, heard, playing, playingView = { model, trackOf: (t) => t }) {
    const rows = root.querySelectorAll('.trk');
    const bar = heard === null ? 0 : Math.floor(heard);
    const step = heard === null ? -1 : Math.floor((heard - bar) * 16);
    if (bar !== laneBar) {
      laneBar = bar;
      laneStep = -2;
      rows.forEach((row) => {
        const cells = laneCells(trackPatterns().get(playingView.trackOf(track(row.dataset.t))?.name), bar);
        row.querySelectorAll('.lane i').forEach((cell, k) => (cell.className = cells[k] === 2 ? 'h' : cells[k] === 1 ? 'd' : ''));
      });
    }
    if (step !== laneStep) {
      laneStep = step;
      rows.forEach((row) => row.querySelectorAll('.lane i').forEach((cell, k) => cell.classList.toggle('now', k === step)));
    }
    rows.forEach((row) => {
      const name = row.dataset.t;
      const heardTrack = playingView.trackOf(track(name));
      let l = (level.get(name) ?? 0) * Math.exp(-dtMs / 150);
      for (const hap of audible(heardTrack, playingView.model) ? (playing?.get(heardTrack.name)?.onsets ?? []) : []) {
        l = Math.max(l, Math.min(1, (hap.value.gain ?? 1) * (hap.value.velocity ?? 1)));
      }
      level.set(name, l);
      row.querySelector('.vm i').style.transform = `scaleY(${l.toFixed(3)})`;
    });
  }

  return { render, frame, select, selected: () => selected, track };
}
