// Keys: the MacBook keyboard (Ableton's layout: A W S E D F T G Y H U J K play notes,
// Z/X octave, C/V velocity; armed by KEYS; the code editor's focus always wins) and any MIDI keyboard
// (through Rust, `midi-note` events; always plays) play the Keys target live, with the sound of what plays now:
// Keys never run code that is not applied. A note sounds while its key is held (voice.js). REC records over
// the loop, snapped to 1/16, into a new variation and launches it (record.js, edits.recordVariation).
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getAudioContext, getSound, superdough } from '@strudel/webaudio';
import { recordVariation } from './edits.js';
import { noteName, notesToMini } from './grid.js';
import { soundRequests } from './health.js';
import { trackPatterns } from './live.js';
import { computedBy, isDrumTrack } from './model.js';
import { loadSounds } from './preload.js';
import { atBar, createRecorder, recPress, recStarted, recStopped } from './record.js';
import { HOLD_S, heldValue, release, soundOf } from './voice.js';

export const KEYMAP = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };
const LETTER = Object.fromEntries(Object.entries(KEYMAP).map(([k, v]) => [v, k.toUpperCase()]));
const BLACK = [1, 3, 6, 8, 10];
const LEAD_S = 0.005; // a note starts this far ahead of the audio clock, so its start is never already past
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const message = (err) => `${err?.message ?? err}`;

// A track Keys can play: melodic, i.e. not a drum track.
export const playable = (track) => Boolean(track) && !isDrumTrack(track, getSound);
// A track REC can record into: its notes are written out as note("…").
export const recordable = (track) => playable(track) && track.head.fn === 'note' && !computedBy(track);

export function createKeys({ engine, target, status, onChange, onKey }) {
  let armed = false;
  let octave = 2; // A plays c2 (MIDI 36), as in the mock
  let velocity = 100;
  let inputs = { ports: [], errors: [] };
  const held = new Map(); // what pressed a key -> { midi, voice } of the note it started
  let voice = null; // { name, sound, ready }: the target's sound, cached until the next evaluation
  let keyboard = null; // the panel the on-screen keys are drawn in
  let rec = { mode: 'off' };
  const recorder = createRecorder();

  const base = () => (octave + 1) * 12;
  const isDown = (midi) => [...held.values()].some((n) => n.midi === midi);

  // The target's sound, from the playing code. Before anything has played the applied code is evaluated (not
  // started) to get it; a track that is only in typed code waits for ⌘↵.
  function voiceOf(track) {
    if (voice?.name === track.name) return voice;
    const v = { name: track.name, sound: null };
    v.ready = (async () => {
      if (!trackPatterns().has(track.name) && !engine.playing) await engine.evaluateApplied();
      const pattern = trackPatterns().get(track.name);
      if (!pattern) throw new Error(`${track.name} is not in the playing code yet: ⌘↵ applies it`);
      v.sound = soundOf(pattern, Math.floor(Math.max(0, engine.heardCycle() ?? 0)));
      if (!v.sound) throw new Error(`${track.name} plays nothing to take its sound from`);
      return v.sound;
    })();
    v.ready.catch(() => voice === v && (voice = null)); // try again with the next note
    voice = v;
    return v;
  }

  // Loads the target's samples over the keyboard's range, so the first press of a key is not a late load.
  async function warm() {
    const track = target();
    if (!playable(track)) return;
    try {
      const sound = await voiceOf(track).ready;
      const haps = Array.from({ length: 37 }, (_, i) => ({ hasOnset: () => true, value: { ...sound, note: base() - 12 + i } }));
      const { failed } = await loadSounds(soundRequests(haps, getSound));
      if (failed.length) status({ error: `Keys: sounds not loaded: ${failed.join(' · ')}` });
    } catch (err) {
      status({ error: `Keys: ${message(err)}` });
    }
  }

  // Only the pressed key and the input light change, so a key press redraws nothing else.
  function paintKey(midi) {
    keyboard?.querySelector(`.pk[data-m="${midi}"]`)?.classList.toggle('down', isDown(midi));
    keyboard?.querySelector('.kro .led')?.classList.toggle('on', held.size > 0);
  }

  // `id` names what pressed it ('key:a', 'midi:60', 'pointer:48'), so that only its own release ends the note.
  // `t0` is the input event's time.
  let notes = 0;
  async function noteOn(id, midi, vel, t0) {
    if (held.has(id)) return;
    const note = { midi, voice: `${id}#${++notes}` };
    held.set(id, note);
    try {
      const track = target();
      if (!playable(track)) return;
      if (recorder.recording) recorder.noteOn(midi, engine.heardCycle());
      const ctx = getAudioContext();
      if (ctx.state !== 'running') await engine.audio(); // a MIDI note can be the first sound of the session
      const v = voiceOf(track);
      const sound = v.sound ?? (await v.ready);
      const at = ctx.currentTime + LEAD_S;
      superdough(heldValue(sound, midi, vel / 127, note.voice), at, HOLD_S, engine.cps).catch((err) => status({ error: `Keys: ${message(err)}` }));
      if (held.get(id) !== note) release(note.voice, at); // let go while its sound was found: a short note
      onKey?.(performance.now() - t0 + (at - ctx.currentTime) * 1000);
    } catch (err) {
      if (held.get(id) === note) held.delete(id);
      status({ error: `Keys: ${message(err)}` });
    } finally {
      paintKey(midi);
    }
  }

  function noteOff(id) {
    const note = held.get(id);
    if (!note) return;
    held.delete(id);
    release(note.voice, getAudioContext().currentTime);
    if (recorder.recording && !isDown(note.midi)) recorder.noteOff(note.midi, engine.heardCycle());
    paintKey(note.midi);
  }

  // Computer keys, when KEYS is armed and the focus is not in the editor or a text field.
  document.addEventListener(
    'keydown',
    (e) => {
      if (!armed || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('.cm-editor, input, textarea')) return;
      const key = e.key.toLowerCase();
      if (key in KEYMAP) {
        if (!e.repeat) noteOn(`key:${key}`, base() + KEYMAP[key], velocity, e.timeStamp);
      } else if (key === 'z' || key === 'x') {
        octave = clamp(octave + (key === 'x' ? 1 : -1), 0, 8); // held notes keep sounding until their key is up
        onChange();
        warm();
      } else if (key === 'c' || key === 'v') {
        velocity = clamp(velocity + (key === 'v' ? 20 : -20), 1, 127);
        onChange();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  document.addEventListener('keyup', (e) => noteOff(`key:${e.key.toLowerCase()}`));
  window.addEventListener('blur', () => [...held.keys()].filter((id) => id.startsWith('key:')).forEach(noteOff));

  // MIDI keyboards always play; a keyboard plugged in while the app runs is connected by Rust (`midi-inputs`).
  listen('midi-note', ({ payload }) =>
    payload.on ? noteOn(`midi:${payload.note}`, payload.note, payload.velocity, performance.now()) : noteOff(`midi:${payload.note}`),
  ).catch((err) => status({ error: `MIDI input: ${message(err)}` }));
  listen('midi-inputs', ({ payload }) => {
    inputs = payload;
    onChange();
  }).catch((err) => status({ error: `MIDI input: ${message(err)}` }));
  async function connectMidi() {
    try {
      inputs = await invoke('midi_inputs');
    } catch (err) {
      inputs = { ports: [], errors: [message(err)] };
    }
    onChange();
  }

  // REC (record.js has its timing). Bar lines are timed with setTimeout, not animation frames, so this works
  // with the window covered.
  let cancelBoundary;
  let follow; // while recording: the last heard position, for a take cut short by Stop
  let lastHeard = 0;
  const following = (on) => {
    clearInterval(follow);
    if (on) follow = setInterval(() => (lastHeard = engine.heardCycle() ?? lastHeard), 50);
  };
  const onBar = (bar, action) => atBar(bar, engine.heardCycle, () => engine.cps, action);

  function recording(next) {
    rec = next;
    recorder.start(rec.start);
    lastHeard = rec.start;
    following(true);
    cancelBoundary?.();
    cancelBoundary = onBar(rec.start, onChange); // "from bar N" becomes "recording" at the bar line
  }

  function toggleRec() {
    const heard = engine.heardCycle();
    if (rec.mode === 'off' && !recordable(target())) return status({ error: 'REC needs a track whose notes are written as note("…")' });
    const next = recPress(rec, heard, target()?.name);
    if (next.mode === 'recording' && rec.mode === 'off') recording(next);
    else if (next.mode === 'stopping' && rec.mode === 'recording') {
      rec = next;
      cancelBoundary?.();
      cancelBoundary = onBar(rec.stop, () => finish(rec));
    } else rec = next;
    onChange();
  }

  // Playback started or stopped (the scheduler's toggle).
  function toggled(started) {
    if (started) {
      const next = recStarted(rec);
      if (next !== rec) recording(next);
    } else {
      const next = recStopped(rec, lastHeard);
      if (next.mode === 'finish') finish(next);
      else rec = next;
    }
    onChange();
  }

  function finish(take) {
    cancelBoundary?.();
    following(false);
    const { notes, bars } = recorder.stop(take.stop);
    rec = { mode: 'off' };
    onChange();
    const track = engine.model.tracks.find((t) => t.name === take.target);
    if (!notes.length) return status({ text: 'nothing recorded' });
    const text = notesToMini(notes, bars);
    if (!recordable(track)) return status({ error: `take not written: ${take.target} is gone or computed; its notes: ${text}` });
    const { name, changes } = recordVariation(engine.model, engine.code(), track, text);
    if (!engine.edit(changes, { t0: performance.now() })) return status({ error: `take not written while the code has an error; its notes: ${text}` });
    status({ text: `${name}: ${notes.length} note${notes.length > 1 ? 's' : ''}, ${bars} bar${bars > 1 ? 's' : ''}` });
  }

  // What REC shows: off, armed, "from bar N" until the take's first bar line, recording, "to bar N".
  function recText() {
    const heard = engine.heardCycle();
    if (rec.mode === 'recording') return heard !== null && heard < rec.start ? `from bar ${rec.start + 1}` : 'recording';
    if (rec.mode === 'stopping') return `to bar ${rec.stop + 1}`;
    return rec.mode;
  }

  // The Keys tab: inputs, target, octave, velocity, REC state, then the keyboard (mock keysHTML).
  function html(track) {
    const lo = base() - 12;
    const hi = base() + 24;
    let whites = 0;
    for (let m = lo; m <= hi; m++) if (!BLACK.includes(m % 12)) whites++;
    const w = 100 / whites;
    let wi = 0;
    let kb = '';
    for (let m = lo; m <= hi; m++) {
      const black = BLACK.includes(m % 12);
      const mapped = m >= base() && m <= base() + 12;
      const cls = `pk ${black ? 'b' : 'w'}${mapped && armed ? ' map' : ''}${isDown(m) ? ' down' : ''}`;
      const pos = black ? `left:calc(${wi * w}% - ${w * 0.32}%);width:${w * 0.64}%` : `left:${wi * w}%;width:${w}%`;
      kb += `<button class="${cls}" data-m="${m}" style="${pos}"><span class="lt">${mapped ? LETTER[m - base()] : ''}</span><span class="nm">${m % 12 === 0 ? noteName(m).toUpperCase() : ''}</span></button>`;
      if (!black) wi++;
    }
    const ro = (label, value, small = '', cls = '') =>
      `<div class="kro"><label class="cap">${label}</label><b class="${cls}">${esc(value)}</b>${small ? `<small>${esc(small)}</small>` : ''}</div>`;
    const input = inputs.ports.length ? inputs.ports.join(', ') : 'computer keys';
    return `<div class="krow">
      <div class="kro"><i class="led${held.size ? ' on' : ''}"></i><label class="cap">Input</label><b>${esc(input)}</b>${inputs.ports.length ? '<small>+ computer keys</small>' : ''}</div>
      ${inputs.errors.length ? `<div class="kro"><b class="err">${esc(inputs.errors.join(' · '))}</b></div>` : ''}
      ${ro('Target', track ? track.name : '—')}
      ${ro('Octave', noteName(base()).toUpperCase(), 'Z X', armed ? '' : 'off')}
      ${ro('Velocity', String(velocity), 'C V', armed ? '' : 'off')}
      ${ro('Rec', recText(), '', rec.mode === 'off' ? 'off' : 'rec')}
    </div><div class="kb">${kb}</div>`;
  }

  // Clicking the on-screen keys plays too.
  function bindKeyboard(root) {
    keyboard = root;
    root.addEventListener('pointerdown', (e) => {
      const key = e.target.closest('.pk');
      if (!key) return;
      const midi = +key.dataset.m;
      const id = `pointer:${midi}`;
      noteOn(id, midi, velocity, e.timeStamp);
      const up = () => {
        noteOff(id);
        document.removeEventListener('pointerup', up);
      };
      document.addEventListener('pointerup', up);
      e.preventDefault();
    });
  }

  let warmed = null;
  return {
    get armed() {
      return armed;
    },
    get rec() {
      return rec.mode;
    },
    // REC lit: a take is being recorded now (not while it waits for its first bar line).
    get recLit() {
      const heard = engine.heardCycle();
      return rec.mode === 'stopping' || (rec.mode === 'recording' && heard !== null && heard >= rec.start);
    },
    get octave() {
      return octave;
    },
    toggleArmed() {
      armed = !armed;
      if (!armed) [...held.keys()].filter((id) => id.startsWith('key:')).forEach(noteOff);
      else engine.audio().then(warm, (err) => status({ error: `Keys: ${message(err)}` }));
      onChange();
    },
    // The target or the playing code may have changed: the next note takes the sound again, and an armed
    // Keys loads it now.
    retarget() {
      const name = target()?.name ?? null;
      if (name === warmed) return;
      warmed = name;
      voice = null;
      if (armed) warm();
    },
    evaluated() {
      voice = null;
      warmed = null;
      if (armed) this.retarget();
    },
    toggleRec,
    toggled,
    connectMidi,
    html,
    bindKeyboard,
    isDown,
  };
}
