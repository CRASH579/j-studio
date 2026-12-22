import { ChangeSet } from '@codemirror/state';
import { m } from '@strudel/mini';
import { afterEach, describe, expect, it } from 'vitest';
import { soloed } from '../src/live.js';
import { parseSong } from '../src/model.js';
import { faderValue } from '../src/tracks.js';
import { activeRanges, audible, dropOrphanSolos, frameOutcome, laneCells, nowPlaying, playingTrack, playingView, soloLit } from '../src/playing.js';

const CODE = 'kick: s("bd*4")\nbass: note("c2 ~ eb2 _")\n_hats: s("hh*8")';
const model = parseSong(CODE);
// Each track's head mini-notation as its pattern, located in CODE (as the transpiler would locate it).
const patterns = new Map(model.tracks.map((t) => [t.name, m(t.head.str.text, t.head.str.from - 1)]));
afterEach(() => soloed.clear());

describe('laneCells', () => {
  it('marks onsets and held steps of one bar', () => {
    expect(laneCells(patterns.get('kick'), 3).join('')).toBe('2111211121112111');
    expect(laneCells(patterns.get('bass'), 0).join('')).toBe('2111000021111111'); // `_` holds eb2
    expect(laneCells(undefined, 0)).toEqual(Array(16).fill(0));
  });
});

describe('nowPlaying', () => {
  it('finds what sounds at the heard position and what started since the last frame', () => {
    const now = nowPlaying(0.6, 0.45, patterns);
    expect(now.get('kick').active.map((h) => h.whole.begin.valueOf())).toEqual([0.5]);
    expect(now.get('kick').onsets.map((h) => h.whole.begin.valueOf())).toEqual([0.5]);
    expect(now.get('bass').active.map((h) => h.value)).toEqual(['eb2']);
    expect(nowPlaying(0.7, 0.6, patterns).get('bass').onsets).toEqual([]); // eb2 started earlier
    expect(nowPlaying(0.6, null, patterns).get('kick').onsets).toEqual([]); // the first frame has no onsets
  });
});

describe('audible and activeRanges', () => {
  it('lights the atoms of heard tracks only, mapped into the editor', () => {
    const playing = nowPlaying(0.6, 0.45, patterns);
    const ranges = activeRanges(playing, model, (pos) => pos + 100);
    expect(ranges.map((r) => CODE.slice(r.from - 100, r.to - 100))).toEqual(['bd', '4', 'eb2']); // hats are muted
    soloed.add('bass');
    expect(activeRanges(playing, model, (pos) => pos).map((r) => CODE.slice(r.from, r.to))).toEqual(['eb2']);
  });

  it('follows Strudel: an S label silences every other track', () => {
    const solo = parseSong('Snare: s("sd")\nkick: s("bd")');
    expect(solo.tracks.map((t) => audible(t, solo))).toEqual([true, false]);
  });
});

describe('faderValue', () => {
  it('never gives NaN or Infinity: a fader without width or a move without distance writes nothing or a number', () => {
    expect(faderValue(0.5, 0, 0)).toBeNull(); // detached fader: width 0
    expect(faderValue(0.5, 3, 0)).toBeNull();
    expect(faderValue(0.5, Number.NaN, 100)).toBeNull();
    expect(faderValue(0.5, 0, 100)).toBeCloseTo(0.6);
    expect(faderValue(0.5, 1000, 100)).toBeCloseTo(1.2);
    expect(faderValue(0.5, 10, 100, true)).toBeCloseTo(0.624); // shift: fine
  });
});

describe('panel solo follows the playing code', () => {
  const SRC = 'pad: s("a")\nkick: s("bd")';
  const playing = parseSong(SRC);
  const viewFor = (typedCode, from, to, insert) => {
    const changes = ChangeSet.of({ from, to, insert }, SRC.length);
    return { typed: parseSong(typedCode), view: playingView(playing, (pos, a) => changes.mapPos(pos, a)) };
  };
  it('a solo survives a typed, unapplied rename and the row still shows S', () => {
    soloed.add('pad');
    const { typed, view } = viewFor('keys: s("a")\nkick: s("bd")', 0, 3, 'keys');
    expect(dropOrphanSolos(view.model)).toBe(false);
    expect([...soloed]).toEqual(['pad']);
    expect(soloLit(typed.tracks[0], view)).toBe(true);
    expect(soloLit(typed.tracks[1], view)).toBe(false);
  });
  it('is dropped once the rename is applied and the old name no longer plays', () => {
    soloed.add('pad');
    expect(dropOrphanSolos(parseSong('keys: s("a")\nkick: s("bd")'))).toBe(true);
    expect(soloed.size).toBe(0);
    expect(dropOrphanSolos(parseSong(SRC))).toBe(false);
  });
  it('backspacing the name and retyping it keeps the solo', () => {
    soloed.add('pad');
    const cut = viewFor('pa: s("a")\nkick: s("bd")', 2, 3, '');
    expect(dropOrphanSolos(cut.view.model)).toBe(false);
    expect(soloLit(cut.typed.tracks[0], cut.view)).toBe(true);
    const back = viewFor(SRC, 0, 0, '');
    expect(soloLit(back.typed.tracks[0], back.view)).toBe(true);
    expect([...soloed]).toEqual(['pad']);
  });
});

describe('frameOutcome', () => {
  it('reports a drawing error once and clears only its own message', () => {
    const first = frameOutcome(null, new Error('bad scale'), null);
    expect(first.update).toEqual({ playback: 'display: bad scale' });
    expect(frameOutcome(first.message, new Error('bad scale'), 'display: bad scale').update).toBeNull();
    expect(frameOutcome(first.message, null, 'display: bad scale').update).toEqual({ playback: null });
    expect(frameOutcome(first.message, null, 'another problem').update).toBeNull();
    expect(frameOutcome(null, null, null).update).toBeNull();
  });
});

describe('typed changes not yet applied', () => {
  const playingModel = parseSong('pad: s("a")\nkick: s("bd")');
  it('a typed rename still finds the playing track', () => {
    const src = 'pad: s("a")\nkick: s("bd")';
    const changes = ChangeSet.of({ from: 0, to: 3, insert: 'keys' }, src.length);
    const typed = parseSong('keys: s("a")\nkick: s("bd")');
    const p = playingTrack(typed.tracks[0], playingModel, (pos, a) => changes.mapPos(pos, a));
    expect(p.name).toBe('pad');
    expect(playingTrack(typed.tracks[1], playingModel, (pos, a) => changes.mapPos(pos, a)).name).toBe('kick');
  });
  it('a typed `_` leaves the playing track heard', () => {
    const src = 'pad: s("a")\nkick: s("bd")';
    const changes = ChangeSet.of({ from: 0, insert: '_' }, src.length);
    const typed = parseSong('_pad: s("a")\nkick: s("bd")');
    expect(typed.tracks[0].muted).toBe(true);
    const p = playingTrack(typed.tracks[0], playingModel, (pos, a) => changes.mapPos(pos, a));
    expect(p.muted).toBe(false);
    expect(audible(p, playingModel)).toBe(true);
  });
});
