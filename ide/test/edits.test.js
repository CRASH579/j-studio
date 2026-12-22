import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { freeName, makeEditable, recordVariation, setAtom, setHead, setString, formatNumber, setControl, setTempo, toggleMute } from '../src/edits.js';
import { parseSong } from '../src/model.js';

// Applies change specs the way the editor does (one CodeMirror transaction).
const apply = (code, changes) => EditorState.create({ doc: code }).update({ changes }).state.doc.toString();
const CODE = `setcpm(124/4)
kick: s("bd*4").bank("RolandTR909").gain(.9)
hats: s("[~ hh]*4").pan(.6)
bass: note("c2 eb2").s("sawtooth").lpf(600)
pad: note("c4").gain(sine)`;
const song = parseSong(CODE);
const [kick, hats, bass, pad] = song.tracks;

describe('formatNumber', () => {
  it('writes numbers like Strudel songs', () => {
    expect(formatNumber(0.8)).toBe('.8');
    expect(formatNumber(0.123)).toBe('.12');
    expect(formatNumber(1)).toBe('1');
    expect(formatNumber(-0.25)).toBe('-.25');
    expect(formatNumber(612.4, { max: 16000 })).toBe('612');
    expect(formatNumber(12345, { max: 16000 })).toBe('12350');
  });
});

describe('panel edits', () => {
  it('rewrites a number in place', () => {
    expect(apply(CODE, setControl(kick, 'gain', 0.5))).toContain('kick: s("bd*4").bank("RolandTR909").gain(.5)');
    expect(apply(CODE, setControl(bass, 'cutoff', 420, { max: 16000 }))).toContain('.lpf(420)');
  });

  it('adds a missing mixer call in the mixer order', () => {
    expect(apply(CODE, setControl(hats, 'gain', 0.6))).toContain('hats: s("[~ hh]*4").gain(.6).pan(.6)');
    expect(apply(CODE, setControl(bass, 'gain', 0.7))).toContain('.lpf(600).gain(.7)');
  });

  it('adds a sound setting before the mixer calls', () => {
    expect(apply(CODE, setControl(kick, 'room', 0.3))).toContain('.bank("RolandTR909").room(.3).gain(.9)');
  });

  it('leaves a computed argument alone', () => {
    expect(setControl(pad, 'gain', 0.5)).toBeNull();
  });

  it('mutes and unmutes with the _ prefix', () => {
    const muted = apply(CODE, toggleMute(kick));
    expect(muted).toContain('_kick: s(');
    expect(apply(muted, toggleMute(parseSong(muted).tracks[0]))).toBe(CODE);
  });

  it('sets the tempo, adding setcpm when the song has none', () => {
    expect(apply(CODE, setTempo(song, 128))).toMatch(/^setcpm\(128\/4\)/);
    const bare = '// @title A\n\nkick: s("bd")';
    expect(apply(bare, setTempo(parseSong(bare), 120))).toBe('// @title A\n\nsetcpm(120/4)\nkick: s("bd")');
  });

  it('rewrites setCpm and leaves a fixed tempo alone', () => {
    const cpm = 'setCpm(124/4)\na: s("x")';
    expect(apply(cpm, setTempo(parseSong(cpm), 128))).toBe('setCpm(128/4)\na: s("x")');
    expect(setTempo(parseSong('setcps(.5)\na: s("x")'), 128)).toBeNull();
  });
});

describe('variation constants stay unchanged', () => {
  const V = 'const bassA = note("c2").gain(.8).lpf(sine)\nbass: bassA\nbass2: bassA.s("saw").gain(.5)\nbass3: bassA.gain(sine)';
  const [b, b2, b3] = parseSong(V).tracks;
  it('overrides a shared number on the track\'s own line', () => {
    const out = apply(V, setControl(b, 'gain', 0.3));
    expect(out).toContain('bass: bassA.gain(.3)\n');
    expect(out.startsWith('const bassA = note("c2").gain(.8).lpf(sine)\n')).toBe(true);
  });
  it('rewrites the line\'s own gain', () => {
    expect(apply(V, setControl(b2, 'gain', 0.7))).toContain('bass2: bassA.s("saw").gain(.7)');
  });
  it('treats a shared computed argument as read-only', () => {
    expect(setControl(b, 'lpf', 500, { max: 16000 })).toBeNull();
    expect(setControl(b3, 'gain', 0.5)).toBeNull();
  });
});

describe('step strings', () => {
  it('replaces the head mini-notation', () => {
    expect(apply(CODE, setHead(kick, 'bd ~ bd ~'))).toContain('s("bd ~ bd ~")');
  });
});

describe('sound strings', () => {
  it('switches the wave or the bank, or adds the call before the mixer', () => {
    expect(apply(CODE, setString(bass, 's', 'square'))).toContain('bass: note("c2 eb2").s("square").lpf(600)');
    expect(apply(CODE, setString(kick, 'bank', 'RolandTR808'))).toContain('s("bd*4").bank("RolandTR808").gain(.9)');
    expect(apply(CODE, setString(hats, 'bank', 'RolandTR808'))).toContain('s("[~ hh]*4").bank("RolandTR808").pan(.6)');
  });
});

describe('make editable', () => {
  it('writes the notes out and drops the calls that computed them', () => {
    const code = 'chords: chord("<Cm7 Ab^7>").voicing().s("gm_epiano1").room(.4)';
    const [chords] = parseSong(code).tracks;
    expect(apply(code, makeEditable(chords, '[c3,eb3,g3,bb3]'))).toBe('chords: note("[c3,eb3,g3,bb3]").s("gm_epiano1").room(.4)');
  });

  it('writes drum steps out as s("…")', () => {
    const code = 'hats: s("hh*4").every(2, fast(2)).bank("RolandTR909")';
    const [hats] = parseSong(code).tracks;
    expect(apply(code, makeEditable(hats, '<[hh hh] hh>', 's'))).toBe('hats: s("<[hh hh] hh>").bank("RolandTR909")');
  });

  it('refuses to write nothing, so a computed line is never lost', () => {
    const [chords] = parseSong('chords: chord("<Cm7>").voicing()').tracks;
    expect(makeEditable(chords, '~')).toBeNull();
    expect(makeEditable(chords, '')).toBeNull();
  });
});

describe('one note', () => {
  it('replaces one atom and keeps the rest as written', () => {
    const at = { from: CODE.indexOf('eb2'), to: CODE.indexOf('eb2') + 3 };
    expect(apply(CODE, setAtom(at, 'g1'))).toContain('note("c2 g1")');
  });
});

describe('recording into a new variation', () => {
  it('keeps the inline loop as a variation and launches the recording', () => {
    const { name, changes } = recordVariation(song, CODE, bass, 'c2 _ eb2 ~');
    expect(name).toBe('bassRec1');
    const out = apply(CODE, changes);
    expect(out).toContain('const bassA = note("c2 eb2")\nconst bassRec1 = note("c2 _ eb2 ~")\nkick:');
    expect(out).toContain('bass: bassRec1.s("sawtooth").lpf(600)');
    expect(parseSong(out).tracks.find((t) => t.name === 'bass').ref.name).toBe('bassRec1');
  });

  it('never names a variation with a capital S, which Strudel would solo', () => {
    const song = parseSong('Snare: s("sd")');
    expect(freeName(song, 'SnareRec', [1])).toBe('snareRec1');
  });

  it('records over a variation with the next free name and keeps its sound calls', () => {
    const code = 'const bassA = note("c2").lpf(400)\nconst bassRec1 = note("g1")\nbass: bassA.s("sawtooth")';
    const s = parseSong(code);
    const out = apply(code, recordVariation(s, code, s.tracks[0], 'eb2').changes);
    expect(out).toBe('const bassA = note("c2").lpf(400)\nconst bassRec1 = note("g1")\nconst bassRec2 = note("eb2").lpf(400)\nbass: bassRec2.s("sawtooth")');
  });
});

it('keeps a shared variation intact when choosing a new synth for one track', () => {
  const code = 'const groove = note("c2").s("sawtooth")\nbass: groove.gain(.7)\nother: groove';
  const track = parseSong(code).tracks[0];
  expect(apply(code, setString(track, 's', 'square'))).toBe(code.replace('bass: groove', 'bass: groove.s("square")'));
});
