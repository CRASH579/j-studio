// Sound knobs: a knob for each setting already on the line, grouped Source, Envelope,
// Filter, Drive, Space; the + adds any setting from Strudel's reference. A drag rewrites the number and is
// heard on the next scheduler tick (live.js). The source box is the mock's: Synth (wave buttons, `.s`) for an
// oscillator, Sample (bank buttons, `.bank`) for a drum track, else the sound's name. Drawing follows the
// mock's knob() and dev().
import { getSound, soundMap } from '@strudel/webaudio';
import { startDrag } from './drag.js';
import { formatNumber, setControl, setString } from './edits.js';
import { fuzzyFilter } from './fuzzy.js';
import { isDrumTrack, trackSounds } from './model.js';
import { GROUPS, addable, fromN, knobsOf, startValue, toN } from './params.js';
import { openPicker } from './picker.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function arc(a0, a1) {
  const r = 11;
  const pt = (a) => [16 + r * Math.sin((a * Math.PI) / 180), 16 - r * Math.cos((a * Math.PI) / 180)];
  if (Math.abs(a1 - a0) < 0.5) a1 = a0 + 0.5;
  const [x0, y0] = pt(a0);
  const [x1, y1] = pt(a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

// What a knob shows: 16000 -> 16k, .25 -> .25.
function shown(v, p) {
  if (p.max > 100) return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : String(Math.round(v));
  return formatNumber(v, p);
}

function knobHTML(k) {
  const ro = k.value === null;
  const v = ro ? k.def : k.value;
  const ang = -135 + 270 * toN(v, k);
  const a = (ang * Math.PI) / 180;
  const value = k.bip ? arc(Math.min(0, ang), Math.max(0, ang)) : arc(-135, ang);
  return `<div class="kn${ro ? ' ro' : ''}" data-k="${esc(k.name)}" tabindex="0" title=".${esc(k.name)}(${esc(k.call.args[0].text)})${k.doc ? ` — ${esc(k.doc)}` : ''}">
    <span class="kl">${esc(k.label)}</span><svg viewBox="0 0 32 32"><path class="kt" d="${arc(-135, 135)}"/><path class="kv" d="${value}"/><line class="ki" x1="${(16 + 4 * Math.sin(a)).toFixed(2)}" y1="${(16 - 4 * Math.cos(a)).toFixed(2)}" x2="${(16 + 9 * Math.sin(a)).toFixed(2)}" y2="${(16 - 9 * Math.cos(a)).toFixed(2)}"/></svg>
    <span class="kvv">${ro ? 'fx' : shown(v, k)}</span></div>`;
}

// The mock's wave buttons (WAVE_L), for the oscillators superdough registers.
const WAVES = [['sawtooth', 'saw'], ['square', 'square'], ['triangle', 'tri'], ['supersaw', 'super'], ['sine', 'sine']];
const isWave = (name) => WAVES.some(([w]) => w === name);

// Drum-machine banks in Strudel's sound map: `RolandTR909_bd` -> RolandTR909.
export function drumBanks() {
  const banks = new Set();
  for (const [key, sound] of Object.entries(soundMap.get())) {
    if (sound.data?.tag === 'drum-machines' && key.includes('_')) banks.add(key.slice(0, key.lastIndexOf('_')));
  }
  return [...banks].sort();
}

const dev = (title, body, code = '') =>
  `<div class="dev"><div class="dev-h"><span>${title}</span>${code ? `<code>${code}</code>` : ''}</div><div class="dev-b">${body}</div></div>`;

// The source box: what the track plays, and the buttons that change it.
function sourceBox(track, model, knobs) {
  const { names, bank } = trackSounds(track);
  if (isDrumTrack(track, getSound)) {
    // this bank, the banks the song's other drum tracks use, and … for every bank
    const used = model.tracks.map((t) => trackSounds(t).bank).filter((b) => b && getSound(`${b}_${names[0]}`));
    const shown = [...new Set([bank, ...used].filter(Boolean))];
    const buttons = shown.map((b) => `<button class="${b === bank ? 'on' : ''}" data-act="bank" data-v="${esc(b)}">${esc(b)}</button>`).join('');
    return dev('Sample', `<div class="seg">${buttons}<button data-act="banks" title="Every drum machine">…</button></div>${knobs}`, '.bank');
  }
  if (names.length === 1 && isWave(names[0])) {
    const buttons = WAVES.filter(([w]) => getSound(w))
      .map(([w, label]) => `<button class="${w === names[0] ? 'on' : ''}" data-act="wave" data-v="${w}">${label}</button>`)
      .join('');
    return dev('Synth', `<div class="wave">${buttons}</div>${knobs}`, '.s');
  }
  const sound = names.length ? `<div class="snd">${esc(names.join(' '))}${bank ? `<small>${esc(bank)}</small>` : ''}</div>` : '';
  return sound || knobs ? dev('Sound', sound + knobs, names.length ? '.s' : '') : '';
}

// The chain of device boxes for a track.
export function chainHTML(track, model) {
  const knobs = knobsOf(track);
  const boxes = GROUPS.map((group) => {
    const ks = knobs.filter((k) => k.group === group).map(knobHTML).join('');
    if (group === 'Source') return sourceBox(track, model, ks);
    return ks ? dev(group, ks) : '';
  });
  return `<div class="chain">${boxes.join('')}<button class="dev add" data-act="add-setting" title="Add a setting">+</button></div>`;
}

// Pointer and key handling for knobs inside `root`. `track()` is the shown track now.
export function bindKnobs(root, { engine, track }) {
  const knobFor = (el) => knobsOf(track()).find((k) => k.name === el.dataset.k);
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.kn');
    if (!el || el.classList.contains('ro') || e.button !== 0 || engine.stale) return;
    const k0 = knobFor(el);
    if (!k0) return;
    const n0 = toN(k0.value, k0);
    const y0 = e.clientY;
    el.focus();
    startDrag(e, engine, (ev, edit) => {
      const k = knobFor(el) ?? k0;
      const value = fromN(Math.min(1, Math.max(0, n0 + ((y0 - ev.clientY) / 160) * (ev.shiftKey ? 0.2 : 1))), k);
      if (shown(value, k) !== shown(k.value, k)) edit(setControl(track(), k.name, value, k), { t0: ev.timeStamp });
    });
  });
  root.addEventListener('keydown', (e) => {
    const el = e.target.closest('.kn');
    if (!el || el.classList.contains('ro') || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const k = knobFor(el);
    const n = Math.min(1, Math.max(0, toN(k.value, k) + (e.key === 'ArrowUp' ? 0.02 : -0.02)));
    engine.edit(setControl(track(), k.name, fromN(n, k), k), { t0: e.timeStamp });
  });
  // Hovering a knob highlights its number in the code; leaving it clears only its own highlight.
  root.addEventListener('pointerover', (e) => {
    const el = e.target.closest('.kn');
    const k = el && knobFor(el);
    if (k?.value != null) engine.setHover(k.call.args[0]);
  });
  root.addEventListener('pointerout', (e) => {
    if (e.target.closest('.kn') && !e.relatedTarget?.closest?.('.kn')) engine.setHover(null);
  });
  const setBank = (bank, t0) => engine.edit(setString(track(), 'bank', bank), { t0 });
  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'wave') engine.edit(setString(track(), 's', act.dataset.v), { t0: e.timeStamp });
    else if (act.dataset.act === 'bank') setBank(act.dataset.v, e.timeStamp);
    else if (act.dataset.act === 'banks') {
      const { names } = trackSounds(track());
      const banks = drumBanks().filter((b) => names.every((n) => getSound(`${b}_${n}`))); // banks with every sound it plays
      openPicker({ rows: (q) => fuzzyFilter(q, banks).map((b) => ({ label: b, run: () => setBank(b, performance.now()) })) });
    } else if (act.dataset.act === 'add-setting') {
      const options = addable(track());
      openPicker({
        rows: (q) =>
          fuzzyFilter(q, options, (o) => `${o.name} ${o.group}`).map((o) => ({
            label: o.name,
            detail: o.group,
            run: () => engine.edit(setControl(track(), o.name, startValue(o.name), o), { t0: performance.now() }),
          })),
      });
    }
  });
}
