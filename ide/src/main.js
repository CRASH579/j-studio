// Main window: wires the engine (Strudel's editor and scheduler), songs, transport and panels.
import { createDetail } from './detail.js';
import { noteName } from './grid.js';
import { createKeys, recordable } from './keys.js';
import { invoke } from '@tauri-apps/api/core';
import { createEngine } from './engine.js';
import { pickerOpen } from './picker.js';
import { activeRanges, dropOrphanSolos, frameOutcome, nowPlaying, playingView as viewOf } from './playing.js';
import { parseSong } from './model.js';
import { createSongs } from './songs.js';
import { createTracks } from './tracks.js';
import { createTransport } from './transport.js';

const $ = (id) => document.getElementById(id);

// The status line shows real state only: a problem (syntax, evaluation, header, playback, files), else
// progress, else that typed code is waiting for ⌘↵ while the song plays.
const state = { syntax: null, evaluation: null, header: null, playback: null, timer: null, error: null, text: '', pending: false };
function status(update) {
  Object.assign(state, update);
  const el = $('stp');
  const problem = state.syntax ?? state.evaluation ?? state.header ?? state.playback ?? state.timer ?? state.error;
  el.className = problem ? 'err' : state.pending ? 'pend' : '';
  el.textContent = problem ? `✕ ${problem}` : state.text || (state.pending ? '● not applied' : '');
}

status.error = () => state.error; // the owners in transport.js clear only the message they raised

let songs, transport, tracks, detail, keys;
const engine = createEngine({
  root: $('editor'),
  onModel: (model, error) => {
    // While the code does not parse, the panels show the last good song and do not write (stale offsets).
    document.body.classList.toggle('stale', Boolean(error));
    renderPanels();
    songs?.changed();
    const syntax = error ? `line ${lineOf(error.at)}: ${error.message.replace(/ \(\d+:\d+\)$/, '')}` : null;
    status({ syntax, pending: engine.playing && engine.applied.dirty });
  },
  onStatus: (update) => status({ ...update, pending: engine.playing && engine.applied.dirty }),
  onToggle: (started) => { keys?.toggled(started); transport?.toggled(started); },
  onRun: () => transport?.play(),
  onScheduled: (t, now) => transport?.scheduled(t, now),
  onEdit: (times) => transport?.edit(times),
  onEvaluated: (pattern) => { transport?.evaluated(pattern); keys?.evaluated(); },
  onLoad: () => { transport?.stop(); detail?.reset(); }, // a song opens: a play still loading the old song's sounds must not start
  // The cursor's line and column (the mock's readout), and the track whose line it is in gets selected.
  onCursor: ({ pos, line, col }) => {
    $('cursor').textContent = `Ln ${line}, Col ${col}`;
    const t = engine.model.tracks.find((x) => pos >= x.line.from && pos <= x.line.to);
    if (t) tracks?.select(t.name);
  },
});
const lineOf = (pos) => engine.code().slice(0, pos).split('\n').length;

songs = createSongs({ engine, status });
transport = createTransport({ engine, songs, status });
tracks = createTracks({
  engine,
  onSelect: (name) => {
    engine.select(name);
    detail?.render();
    showKeys();
  },
});
keys = createKeys({
  engine,
  target: () => detail.keysTarget(),
  status,
  onChange: () => {
    showKeys();
    detail.render();
  },
  onKey: (latencyMs) => transport.key(latencyMs),
});
detail = createDetail({ engine, keys, selected: () => tracks.selected(), select: (name) => tracks.select(name) });

function renderPanels() {
  tracks?.render(engine.model, playingView());
  detail?.render();
  transport?.show();
  showKeys();
}

// The top bar's KEYS / octave / REC (the mock's keys group).
function showKeys() {
  if (!keys || !detail) return;
  $('keysbtn').classList.toggle('on', keys.armed);
  $('octv').textContent = noteName((keys.octave + 1) * 12).toUpperCase();
  $('octv').classList.toggle('off', !keys.armed);
  const rec = keys.rec;
  $('recbtn').className = `tbtn cap${keys.recLit ? ' rec' : rec !== 'off' ? ' armed' : ''}`; // armed until its bar line
  $('recbtn').disabled = rec === 'off' && !recordable(detail.keysTarget());
  keys.retarget();
}
$('keysbtn').addEventListener('click', () => keys.toggleArmed());
$('recbtn').addEventListener('click', () => keys.toggleRec());
// Inside the editor ⇧⌘K must beat Strudel's keymap (Shift-Mod-k is deleteLine).
engine.addKeymap([{ key: 'Shift-Mod-k', run: () => (keys.toggleArmed(), true) }]);

// Tab moves between the panels (the mock's cyclePanel): tracks, code, detail.
const PANELS = [['#left', () => $('tracks').focus()], ['#centre', () => engine.focus()], ['#detail', () => $('detail').focus()]];
function cyclePanel(back) {
  const at = PANELS.findIndex(([p]) => document.querySelector(p).contains(document.activeElement));
  PANELS[(at < 0 ? 0 : at + (back ? -1 : 1) + PANELS.length) % PANELS.length][1]();
}

document.addEventListener('keydown', (e) => {
  if (pickerOpen() || e.defaultPrevented) return; // the editor's own keymap already handled it
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const typing = e.target.closest?.('.cm-editor, input, textarea');
  if (mod && e.shiftKey && key === 'k') keys.toggleArmed();
  else if (key === 'f9') keys.toggleRec();
  else if (key === 'tab' && !mod) cyclePanel(e.shiftKey);
  else if (mod && key === 'o') songs.pickSong();
  else if (mod && key === 'n') songs.newSong();
  else if (mod && key === 's') songs.save();
  else if (mod && key === '.') transport.stop();
  else if (key === 'escape' && !typing) engine.focus();
  else if (key === ' ' && !typing && !mod) {
    if (!e.repeat) transport.toggle(); // a held Space must not toggle play and stop
  }
  else return;
  e.preventDefault();
});
// A focused button would also click on Space's key-up.
document.addEventListener('keyup', (e) => e.key === ' ' && !e.target.closest?.('.cm-editor, input, textarea') && e.preventDefault());

// One animation frame: what plays now drives the position, lanes, meters and the code highlight.
// The playing code's tracks, which differ from the editor's while typing is not applied; heard state comes from them.
let playingCode = null;
let playingModel = null;
function playingView() {
  const code = engine.applied.code;
  if (code !== playingCode) {
    playingCode = code;
    playingModel = parseSong(code);
  }
  return viewOf(playingModel, (pos, assoc) => engine.applied.pending.mapPos(pos, assoc));
}

let lastFrame = performance.now();
let previousHeard = null;
let activeKey = '';
let frameError = null;
function frame(now) {
  let error = null;
  try {
    drawFrame(now);
  } catch (err) {
    error = err; // one failing query (a bad scale name) must not end the loop for good
  }
  const { message, update } = frameOutcome(frameError, error, state.playback);
  frameError = message;
  if (update) status(update);
  requestAnimationFrame(frame);
}
function drawFrame(now) {
  const dt = now - lastFrame;
  lastFrame = now;
  const view = playingView();
  if (dropOrphanSolos(view.model)) tracks.render(engine.model, view); // the soloed track stopped playing
  const heard = engine.heardCycle();
  const playing = heard === null ? null : nowPlaying(heard, previousHeard);
  previousHeard = heard;
  transport.frame(dt, heard);
  tracks.frame(dt, heard, playing, view);
  detail.frame(heard);
  const ranges = activeRanges(playing, view.model, (pos, assoc) => engine.applied.toEditor(pos, assoc));
  const key = ranges.map((r) => `${r.from}-${r.to}`).join();
  if (key !== activeKey) {
    activeKey = key;
    engine.setActive(ranges);
  }
}

window.addEventListener('pagehide', () => songs.flush());

Promise.all([engine.editor.prebaked, songs.start()])
  .then(() => {
    renderPanels();
    keys.connectMidi();
    requestAnimationFrame(frame);
    return new Promise((r) => requestAnimationFrame(r));
  })
  .then(() => invoke('app_ready'))
  .catch((err) => status({ error: `${err}` }));
