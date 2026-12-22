// Songs: ⌘O opens one (fuzzy), ⌘N makes one from a genre template, ⌘S saves it (file + `versions` row).
// Unsaved edits are kept as a draft row in SQLite and restored on open. The header is parsed only in Rust.
import { invoke } from '@tauri-apps/api/core';
import { fuzzyFilter } from './fuzzy.js';
import { openPicker } from './picker.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_BARS = 32;

export function createSongs({ engine, status }) {
  let current = null; // song name
  let saved = ''; // the code as last saved
  let header = {};
  let draftTimer;
  let headerTimer;

  // The error on the status line stays until another error replaces it or the action that failed succeeds
  // (a new message is not a resolution): `failed` names the action whose error is showing.
  let failed = null;
  const fail = (kind, err) => {
    failed = kind;
    status({ error: `${err}` });
  };
  const ok = (kind) => {
    if (failed !== kind) return;
    failed = null;
    status({ error: null });
  };

  const edited = () => current !== null && engine.code() !== saved;

  function showFile() {
    $('file').innerHTML = current ? `${current}.js${edited() ? '<small>edited</small>' : ''}` : '';
  }

  function showHeader() {
    $('title').textContent = header.title ?? current ?? '';
    $('mkey').textContent = header.key ?? '';
    $('mgenre').textContent = header.genre ?? '';
  }

  async function readHeader() {
    try {
      header = await invoke('parse_header', { code: engine.code() });
      status({ header: null });
    } catch (err) {
      status({ header: `${err}` });
    }
    showHeader();
  }

  async function open(name) {
    flush();
    const song = await invoke('open_song', { name });
    current = song.name;
    saved = song.code;
    engine.load(song.draft ?? song.code);
    status({ text: song.draft ? 'unsaved edits restored' : '' });
    await readHeader();
    showFile();
    ok('open');
  }

  async function save() {
    if (!edited()) return;
    const code = engine.code();
    await invoke('save_song', { name: current, code });
    saved = code;
    showFile();
    ok('save');
  }

  // Keeps the draft row in step with the editor: the code while it differs from the saved file, else none.
  function flush() {
    clearTimeout(draftTimer);
    if (current === null) return;
    invoke('save_draft', { name: current, code: edited() ? engine.code() : null })
      .then(() => ok('draft'))
      .catch((err) => fail('draft', err));
  }

  // After every change of the code: the file label now, the draft and the header shortly after.
  function changed() {
    showFile();
    if (current === null) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(flush, 300);
    clearTimeout(headerTimer);
    headerTimer = setTimeout(readHeader, 250);
  }

  async function pickSong() {
    const list = await invoke('list_songs');
    const rows = (q) => [
      ...fuzzyFilter(q, list.songs, (s) => `${s.title ?? ''} ${s.name}`).map((s) => ({
        label: s.title ?? s.name,
        detail: `${s.name}.js`,
        run: () => open(s.name).catch((err) => fail('open', err)),
      })),
      ...list.problems.map((p) => ({ label: p, error: true })),
    ];
    openPicker({ rows });
  }

  async function newSong() {
    const genres = await invoke('list_genres');
    openPicker({
      rows: (q) =>
        fuzzyFilter(q, genres).map((genre) => ({
          label: genre,
          run: () =>
            openPicker({
              prompt: `${genre} >`,
              rows: () => [],
              onEnter: (title) =>
                invoke('create_song', { title, genre })
                  .then((song) => open(song.name))
                  .catch((err) => fail('open', err)),
            }),
        })),
    });
  }

  // Opens the most recently opened song, or asks for a new one when there is none.
  async function start() {
    const list = await invoke('list_songs');
    if (list.problems.length) status({ error: list.problems.join(' · ') });
    if (list.songs[0]) await open(list.songs[0].name);
    else await newSong();
  }

  return {
    start,
    open,
    save: () => save().catch((err) => fail('save', err)),
    pickSong: () => pickSong().catch((err) => fail('open', err)),
    newSong: () => newSong().catch((err) => fail('open', err)),
    changed,
    flush,
    current: () => current,
    bars: () => header.bars ?? DEFAULT_BARS,
  };
}
