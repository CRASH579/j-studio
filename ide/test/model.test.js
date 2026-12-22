import { describe, expect, it } from 'vitest';
import { getSound, samples } from 'superdough';
import { computedBy, isDrumTrack, trackSounds, gainOf, insertPoint, lastCall, parseSong, trackColor } from '../src/model.js';

const NIGHT_BUS = `// @title Night Bus
// @genre house
// @bars 64
// @key C minor
setcpm(124/4)

kick: s("bd*4").bank("RolandTR909").gain(.9)
_hats: s("[~ hh]*4").bank("RolandTR909").gain(.55).pan(.6)
bass: note("c2 ~ c2 eb2").s("sawtooth").lpf(600)
  .decay(.2)
chords: chord("<Cm7 Ab^7>").voicing().s("gm_epiano1").room(.4)`;

const slice = (code, r) => code.slice(r.from, r.to);

describe('parseSong', () => {
  const song = parseSong(NIGHT_BUS);

  it('finds the tempo and every named line with its ranges', () => {
    expect(song.bpm).toEqual({ value: 124, from: NIGHT_BUS.indexOf('124'), to: NIGHT_BUS.indexOf('124') + 3 });
    expect(song.tracks.map((t) => [t.name, t.muted])).toEqual([
      ['kick', false],
      ['hats', true],
      ['bass', false],
      ['chords', false],
    ]);
    const [kick, hats, bass] = song.tracks;
    expect(slice(NIGHT_BUS, hats.label)).toBe('_hats');
    expect(slice(NIGHT_BUS, kick.head.str)).toBe('bd*4');
    expect(kick.head.fn).toBe('s');
    expect(slice(NIGHT_BUS, lastCall(kick, 'gain').args[0])).toBe('.9');
    expect(lastCall(kick, 'gain').args[0].number).toBe(0.9);
    expect(slice(NIGHT_BUS, bass.line)).toBe('bass: note("c2 ~ c2 eb2").s("sawtooth").lpf(600)\n  .decay(.2)');
    expect(bass.calls.map((c) => c.name)).toEqual(['s', 'lpf', 'decay']);
  });

  it('knows aliases as one control', () => {
    const t = parseSong('a: note("c").cutoff(300)').tracks[0];
    expect(lastCall(t, 'lpf').args[0].number).toBe(300);
  });

  it('reads a line that points at a variation from the constant', () => {
    const code = 'const bassA = note("c2 eb2").lpf(400)\nbass: bassA.s("sawtooth").gain(.8)';
    const [bass] = parseSong(code).tracks;
    expect(bass.ref.name).toBe('bassA');
    expect(slice(code, bass.head.str)).toBe('c2 eb2');
    expect(bass.calls.map((c) => c.name)).toEqual(['lpf', 's', 'gain']);
  });

  it('reports a syntax error with no tracks', () => {
    const r = parseSong('kick: s("bd"');
    expect(r.error.message).toMatch(/Unexpected/);
    expect(r.tracks).toEqual([]);
  });

  it('knows where new constants and a tempo line go', () => {
    expect(song.insert.variation).toBe(NIGHT_BUS.indexOf('kick:'));
    expect(parseSong('// @title A\n\nkick: s("bd")').insert.tempo).toBe('// @title A\n\n'.length);
  });
});

describe('insertPoint', () => {
  const code = 'a: s("x").lpf(300).gain(.8).pan(.2)\nb: s("x").pan(.5)\nc: s("x").room(.3)';
  const [a, b, c] = parseSong(code).tracks;
  it('puts settings before the mixer calls that end the line', () => {
    expect(code.slice(insertPoint(a, 'room'))).toMatch(/^\.gain/);
    expect(code.slice(insertPoint(c, 'lpf'))).toMatch(/^\nb:|^$/);
  });
  it('keeps the mixer order gain then pan', () => {
    expect(code.slice(insertPoint(b, 'gain'))).toMatch(/^\.pan/);
    expect(insertPoint(c, 'pan')).toBe(c.end);
  });
});

describe('gainOf', () => {
  const [a, b, c] = parseSong('a: s("x").gain(.6)\nb: s("x")\nc: s("x").gain(sine)').tracks;
  it('reads the fader from the last .gain call', () => {
    expect(gainOf(a)).toMatchObject({ value: 0.6, written: true, editable: true });
    expect(gainOf(b)).toMatchObject({ value: 1, written: false, editable: true });
    expect(gainOf(c)).toMatchObject({ written: true, editable: false });
  });
});

describe('solo in the code', () => {
  it('marks labels Strudel solos: longer than one character, starting with S, not muted', () => {
    const tracks = parseSong('Snare: s("sd")\nS: s("x")\nkick: s("bd")\n_Shaker: s("hh")').tracks;
    expect(tracks.map((t) => [t.name, t.codeSolo])).toEqual([
      ['Snare', true],
      ['S', false],
      ['kick', false],
      ['Shaker', false],
    ]);
  });
});

describe('tempo forms', () => {
  it('reads setCpm like setcpm', () => {
    const code = 'setCpm(124/4)\na: s("x")';
    const r = parseSong(code);
    expect(r.bpm).toEqual({ value: 124, from: 7, to: 10 });
    expect(r.fixedTempo).toBe(false);
  });
  it('makes cps forms and computed arguments read-only', () => {
    for (const code of ['setcps(0.5)', 'setCps(.5)', 'setcps(124/4)', 'setcpm(bpm/4)', 'setcpm(120)']) {
      const r = parseSong(code + '\na: s("x")');
      expect([code, r.bpm, r.fixedTempo]).toEqual([code, null, true]);
    }
  });
  it('has no tempo flags when the song sets none', () => {
    expect(parseSong('a: s("x")')).toMatchObject({ bpm: null, fixedTempo: false });
  });
});

describe('a track that points at a variation', () => {
  const code = 'const bassA = note("c2").gain(.8)\nbass: bassA\nbass2: bassA.s("saw")';
  const [bass, bass2] = parseSong(code).tracks;
  it('marks calls from the constant shared and the line\'s own not', () => {
    expect(bass.calls.map((c) => [c.name, c.shared])).toEqual([['gain', true]]);
    expect(bass2.calls.map((c) => [c.name, c.shared])).toEqual([['gain', true], ['s', false]]);
    expect(parseSong('a: s("x").gain(.5)').tracks[0].calls[0].shared).toBe(false);
  });
  it('inserts after the variation name, never inside the constant', () => {
    expect(insertPoint(bass, 'room')).toBe(bass.end);
    expect(code.slice(0, insertPoint(bass, 'gain'))).toMatch(/bass: bassA$/);
    expect(insertPoint(bass2, 'gain')).toBe(bass2.end);
    expect(insertPoint(bass2, 'room')).toBe(bass2.end);
  });
  it('shows the shared gain but points the fader at no number', () => {
    expect(gainOf(bass)).toMatchObject({ value: 0.8, editable: true, arg: null });
    expect(gainOf(bass2)).toMatchObject({ value: 0.8, editable: true, arg: null });
  });
  it('keeps a computed shared gain read-only', () => {
    const [t] = parseSong('const v = note("c").gain(sine)\nt: v').tracks;
    expect(gainOf(t)).toMatchObject({ written: true, editable: false, arg: null });
  });
  it('keeps the line\'s own gain in charge', () => {
    const c = 'const v = note("c").gain(.8)\nt: v.gain(.3)';
    const [t] = parseSong(c).tracks;
    expect(gainOf(t)).toMatchObject({ value: 0.3, written: true, editable: true });
    expect(c.slice(gainOf(t).arg.from, gainOf(t).arg.to)).toBe('.3');
    expect(lastCall(bass, 'gain').shared).toBe(true);
    expect(lastCall(t, 'gain').shared).toBe(false);
  });
});

describe('labels Strudel plays', () => {
  it('treats every label with $ as anonymous, not a track', () => {
    const tracks = parseSong('$: s("a")\nS$: s("b")\nkick: s("c")\n_$: s("d")').tracks;
    expect(tracks.map((t) => t.name)).toEqual(['kick']);
  });
});

describe('required fields carry real values', () => {
  it('reports the error position', () => {
    expect(parseSong('kick: s("bd"').error.at).toBe(12);
  });
  it('gives ranges for constants and the variation reference', () => {
    const code = 'const bassA = note("c2")\nbass: bassA.s("saw")';
    const song = parseSong(code);
    expect(song.consts.bassA).toMatchObject({ name: 'bassA', from: 0, to: 24, end: 24 });
    expect(song.consts.bassA.head.fn).toBe('note');
    const { ref } = song.tracks[0];
    expect(code.slice(ref.from, ref.to)).toBe('bassA');
  });
  it('colors tracks from the palette by order', () => {
    expect(trackColor(0)).toBe('#e0705a');
    expect(trackColor(12)).toBe('#e0705a');
    const tracks = parseSong('a: s("x")\nb: s("x")').tracks;
    expect(tracks.map((t) => t.color)).toEqual(['#e0705a', '#b48ee0']);
  });
});

describe('computedBy', () => {
  const track = (line) => parseSong(line).tracks[0];
  it('is null for notes and steps that play as written', () => {
    expect(computedBy(track('a: note("c2 eb2").s("sawtooth").lpf(600).gain(.8)'))).toBeNull();
    expect(computedBy(track('a: s("bd*4").bank("RolandTR909")'))).toBeNull();
  });
  it('names what computes them', () => {
    expect(computedBy(track('a: chord("<Cm7>").voicing()'))).toBe('chord()');
    expect(computedBy(track('a: note("c2").add(12)'))).toBe('.add()');
    expect(computedBy(track('a: s("bd").n("0 1")'))).toBe('.n()');
    expect(computedBy(track('a: s("bd? hh")'))).toBe('?');
    expect(computedBy(track('a: note("c|e")'))).toBe('?');
    expect(computedBy(track('a: note(x)'))).toBe('note()');
  });
});

describe('drum tracks are known by their sound', () => {
  const sounds = { roland_bd: 'drum-machines', roland_hh: 'drum-machines', piano: undefined, bd: 'drum-machines' };
  const lookup = (key) => (key.toLowerCase() in sounds ? { data: { tag: sounds[key.toLowerCase()] } } : undefined);
  const track = (line) => parseSong(line).tracks[0];
  it('by the sample tags of its bank', () => {
    expect(trackSounds(track('x: s("bd*4, [~ hh:2]*2").bank("Roland")'))).toEqual({ names: ['bd', 'hh'], bank: 'Roland' });
    expect(isDrumTrack(track('melody: s("bd*4, hh*2").bank("Roland")'), lookup)).toBe(true);
    expect(isDrumTrack(track('kick: note("c2").s("piano")'), lookup)).toBe(false);
    expect(isDrumTrack(track('kick: s("bd sd").bank("Roland")'), lookup)).toBe(false); // sd is unknown
  });

  it('with Strudel\'s own sound map, as sounds.js loads it', async () => {
    await samples({ RolandTR909_bd: ['bd.wav'], RolandTR909_hh: ['hh.wav'] }, 'https://example.invalid/', { tag: 'drum-machines' });
    await samples({ piano: { c4: 'c4.mp3' } }, 'https://example.invalid/');
    expect(isDrumTrack(track('kick: s("bd*4, [~ hh]*4").bank("RolandTR909")'), getSound)).toBe(true);
    expect(isDrumTrack(track('kick: s("bd*4")'), getSound)).toBe(false); // no bank: not that machine's bd
    expect(isDrumTrack(track('keys: note("c3").s("piano")'), getSound)).toBe(false);
  });
});
