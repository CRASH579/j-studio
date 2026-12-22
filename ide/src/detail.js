// The detail panel under the code: Device (the Drum Rack or the piano roll, then the sound
// knobs) and Keys, for the selected track.
import { makeEditable } from './edits.js';
import { drumText, editableNotes, notesToMini } from './grid.js';
import { playable } from './keys.js';
import { bindKnobs, chainHTML } from './knobs.js';
import { trackPatterns } from './live.js';
import { computedBy } from './model.js';
import { bindRack, drumTracks, rackHTML, rackOf } from './rack.js';
import { bindRoll, rollHTML, rollOf, rollRange } from './roll.js';
import { bindFaders } from './tracks.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const ICON_LOCK = '<svg width="9" height="10" viewBox="0 0 10 11"><rect x="1" y="5" width="8" height="5.5" rx="1" fill="currentColor"/><path d="M3 5V3.5a2 2 0 014 0V5" stroke="currentColor" fill="none" stroke-width="1.2"/></svg>';

export function createDetail({ engine, keys, selected, select }) {
  const body = $('dbody');
  let tab = 'device';
  let range = null;
  let rangeFor = null;
  let bar = 0; // the Drum Rack's bar: the one being heard, unless a bar button pinned one
  let pinned = null;
  let rackShown = false;
  let makeEditableNow = null; // what the Make editable button writes for the shown track
  let asked = null; // the applied code evaluated so computed notes show before playing
  const extraRows = new Map(); // sounds added to a drum track's rack that have no steps yet
  const track = () => engine.model.tracks.find((t) => t.name === selected());
  // Keys play the selected track when it is melodic, else the last melodic track selected, else the first.
  let keysTrack = null;
  const keysTarget = () => {
    const t = track();
    if (playable(t)) keysTrack = t.name;
    return engine.model.tracks.find((x) => x.name === keysTrack && playable(x)) ?? engine.model.tracks.find(playable);
  };
  const shownTrack = () => (tab === 'keys' ? keysTarget() : track());

  function roll(t) {
    const data = rollOf(t);
    if (rangeFor !== t.name) range = null;
    range = rollRange(data, range);
    rangeFor = t.name;
    return { html: rollHTML(t, data, range), data };
  }

  // The lock with its reason, and Make editable when there is something to write (never `note("~")`).
  function lock(reason, changes, snaps) {
    makeEditableNow = changes;
    const button = changes ? `<button class="btn" data-act="make-editable">${snaps ? 'Snap to 1/16' : 'Make editable'}</button>` : '';
    return `<span class="lock">${ICON_LOCK}${esc(reason)}</span>${button}`;
  }

  // A computed track shows what plays: before anything has played, the applied code is evaluated (not started).
  function needsPattern(t) {
    if (!t || engine.playing || trackPatterns().has(t.name) || !computedBy(t) || asked === engine.applied.code) return;
    asked = engine.applied.code;
    engine.evaluateApplied().then(render);
  }

  function render() {
    const focused = document.activeElement?.closest?.('#detail .kn')?.dataset.k;
    document.querySelectorAll('#detail .tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    const t = track();
    $('dchip').style.background = t ? t.color : 'transparent';
    let right = '';
    let html = '';
    rackShown = false;
    makeEditableNow = null;
    if (tab === 'keys') {
      const k = keysTarget();
      needsPattern(k);
      html = keys.html(k) + (k ? roll(k).html : '');
    } else if (t && drumTracks(engine.model).includes(t)) {
      needsPattern(t);
      html = rackHTML(engine.model, t.name, bar, extraRows) + chainHTML(t, engine.model);
      rackShown = true;
      const r = rackOf(t, bar, extraRows);
      if (!r.editable && r.reason) right = lock(r.reason, r.rows.length ? makeEditable(t, drumText(r.rows, r.all), 's') : null, r.snaps);
    } else if (t) {
      needsPattern(t);
      const r = roll(t);
      html = r.html + chainHTML(t, engine.model);
      const notes = editableNotes(r.data);
      if (r.data.lock) right = lock(r.data.lock, notes && makeEditable(t, notesToMini(notes, r.data.bars)), r.data.snaps);
    }
    $('dright').innerHTML = right;
    body.innerHTML = `<div class="dwrap${tab === 'keys' ? ' keys-body' : ''}" style="--tc:${shownTrack()?.color ?? 'var(--acc)'}">${html}</div>`;
    if (focused) body.querySelector(`.kn[data-k="${CSS.escape(focused)}"]`)?.focus(); // a knob keeps the focus
  }

  document.querySelector('#detail .tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    if (tab === 'keys') keys.connectMidi();
    render();
  });
  const panel = $('detail');
  panel.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="make-editable"]') && makeEditableNow) engine.edit(makeEditableNow, { t0: e.timeStamp });
  });
  bindKnobs(panel, { engine, track: shownTrack });
  bindRoll(panel, { engine, track: shownTrack });
  bindRack(panel, {
    engine,
    bar: () => bar,
    setBar: (b) => {
      pinned = pinned === b ? null : b; // the pinned bar's button again: follow playback
      bar = pinned ?? bar;
      render();
    },
    extraRows,
    onSelect: select,
    rerender: render,
  });
  bindFaders(panel, { engine, track: (name) => engine.model.tracks.find((t) => t.name === name), onSelect: select });
  keys.bindKeyboard(panel);

  // Once per frame: the step and playhead under the heard position; the Drum Rack follows the bar.
  function frame(heard) {
    const nextBar = pinned ?? (heard === null ? 0 : Math.floor(heard));
    if (rackShown && nextBar !== bar) {
      bar = nextBar;
      render();
    }
    bar = nextBar;
    const step = heard === null ? -1 : Math.floor((heard - Math.floor(heard)) * 16);
    body.querySelectorAll('.steps [data-s], .rk-head [data-s]').forEach((el) => el.classList.toggle('now', pinned === null && +el.dataset.s === step));
    const r = body.querySelector('.roll');
    if (r) r.style.setProperty('--rp', heard === null ? 0 : (heard % +r.dataset.bars) / +r.dataset.bars);
  }

  // Another song opened: rows added to its racks, the pinned bar and the roll's pitch range start over.
  function reset() {
    extraRows.clear();
    pinned = null;
    bar = 0;
    range = null;
    rangeFor = null;
    asked = null;
    render();
  }

  return { render, frame, keysTarget, reset };
}
