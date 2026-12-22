import { describe, expect, it } from 'vitest';
import { m } from '@strudel/mini';
import { note, s } from '@strudel/core';
import {
  compactSteps,
  drumGrid,
  drumText,
  editableNotes,
  gridNotes,
  headEvents,
  loopBars,
  noteEditKind,
  noteName,
  notesToMini,
  patternNotes,
  rackRows,
  rollData,
  stepString,
  toMidi,
} from '../src/grid.js';
import { parseSong } from '../src/model.js';

const track = (line) => parseSong(line).tracks[0];
const grid = (line) => drumGrid(headEvents(track(line)));
const row = (str) => [...str].map((c) => c === 'x');

describe('drum steps', () => {
  it('reads one row per sound on 16 steps', () => {
    expect(grid('kick: s("bd*4, [~ hh]*4")')).toEqual({
      rows: ['bd', 'hh'],
      bars: 1,
      on: [[row('x...x...x...x...'), row('..x...x...x...x.')]],
    });
    expect(grid('k: s("bd:3 ~ ~ ~")').rows).toEqual(['bd:3']);
  });

  it('reads a loop that changes from bar to bar as one grid per bar', () => {
    const g = grid('k: s("<bd*4 [bd ~ ~ bd]>")');
    expect(g.bars).toBe(2);
    expect(g.on.map(([bd]) => bd.map((x) => (x ? 'x' : '.')).join(''))).toEqual(['x...x...x...x...', 'x...........x...']);
    expect(grid('k: s("bd*3")').reason).toBe('off the 16-step grid');
  });

  it('writes the grid back as explicit steps that play the same grid', () => {
    const { rows, on } = grid('kick: s("bd*4, [~ hh]*4")');
    on[0][0][2] = true; // add a kick on step 3
    const text = stepString(rows, on[0]);
    expect(text).toBe('bd ~ [bd,hh] ~ bd ~ hh ~ bd ~ hh ~ bd ~ hh ~');
    expect(grid(`kick: s("${text}")`).on).toEqual(on);
  });

  it('writes several bars as <[16 steps] …>, a silent bar as ~', () => {
    const g = grid('k: s("<bd*4 [bd ~ ~ bd] ~>")');
    expect(g.bars).toBe(3);
    const text = drumText(g.rows, g.on);
    expect(text).toBe('<[bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~] [bd ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ bd ~ ~ ~] ~>');
    expect(grid(`k: s("${text}")`).on).toEqual(g.on);
  });
});

describe('the Drum Rack rows', () => {
  it('are editable from the code, with rows added by the user', () => {
    const r = rackRows(track('hats: s("[~ hh]*4")'), 0, ['oh'], new Map());
    expect(r).toMatchObject({ rows: ['hh', 'oh'], bars: 1, editable: true, reason: null });
    expect(r.on[1]).toEqual(Array(16).fill(false));
  });

  it('show what the playing pattern plays when the steps are computed, read-only, with the reason', () => {
    const t = track('hats: s("hh*4").every(2, fast(2))');
    const playing = new Map([['hats', s(m('hh*4', 0)).every(2, (x) => x.fast(2))]]);
    const bar0 = rackRows(t, 0, [], playing);
    const bar1 = rackRows(t, 1, [], playing);
    expect(bar0).toMatchObject({ rows: ['hh'], bars: 2, editable: false, reason: '.every()', snaps: false });
    expect(bar0.on[0].filter(Boolean)).toHaveLength(8); // every(2) applies on even cycles
    expect(bar1.on[0].filter(Boolean)).toHaveLength(4);
    expect(rackRows(t, 0, [], new Map()).rows).toEqual([]); // not evaluated yet: nothing to show
  });
});

describe('notes', () => {
  it('finds the loop length, up to 16 bars', () => {
    expect(loopBars(headEvents(track('b: note("c2 eb2")')))).toBe(1);
    expect(loopBars(headEvents(track('b: note("<c2 eb2>")')))).toBe(2);
    expect(loopBars(headEvents(track('b: note("<c2 c2 eb2>")')))).toBe(3);
    expect(loopBars(headEvents(track('b: note("<c2 eb2 g2>")')))).toBe(3);
    expect(loopBars(headEvents(track('b: note("<c2 eb2 g2 bb2 c3>")')))).toBe(5);
  });

  it('leaves a sequence longer than the editor limit intact in drum and note panels', () => {
    const sequence = (first, last, n) => `<${Array(n - 1).fill(first).join(' ')} ${last}>`;
    const drums = sequence('bd', 'cp', 17);
    const notes = sequence('c2', 'd2', 17);
    const r = rackRows(track(`k: s("${drums}")`), 0, [], new Map([['k', s(m(drums, 0))]]));
    expect(r.editable).toBe(false);
    expect(r.reason).toContain('16 bars');
    expect(r.rows).toEqual([]); // a partial rack cannot be written back with Make editable
    const roll = rollData(track(`b: note("${notes}")`), new Map());
    expect(roll.editable).toBe(false);
    expect(editableNotes(roll)).toBeNull();
    expect(grid(`k: s("${sequence('bd', 'cp', 16)}")`).bars).toBe(16);
  });

  it('reads written notes on the grid, with their place in the code', () => {
    const code = 'bass: note("c2 ~ [eb2 g2] _")';
    const { notes } = gridNotes(headEvents(parseSong(code).tracks[0], 1), 1);
    expect(notes.map((n) => [n.step, n.length, noteName(n.midi)])).toEqual([
      [0, 4, 'c2'],
      [8, 4, 'eb2'], // `_` holds the whole [eb2 g2] group for a second step
      [12, 4, 'g2'],
    ]);
    expect(code.slice(notes[1].at.from, notes[1].at.to)).toBe('eb2');
    expect(gridNotes(headEvents(track('b: note("c2 e2 g2")'), 1), 1).reason).toBe('off the 1/16 grid');
  });

  it('reports a word that is not a note instead of failing', () => {
    expect(toMidi('h2')).toBeNaN();
    expect(gridNotes(headEvents(track('b: note("c2 h2")'), 1), 1).reason).toBe('"h2" is not a note');
  });

  it('writes notes back as explicit mini-notation that plays the same notes', () => {
    const notes = [
      { step: 0, length: 4, midi: 36 },
      { step: 2, length: 2, midi: 40 }, // overlaps the c2: second lane
      { step: 16, length: 1, midi: 43 },
    ];
    const text = notesToMini(notes, 2);
    expect(text).toBe('<[c2 ~ ~ ~] [g2 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~]>, <[~ e2 ~ ~ ~ ~ ~ ~] ~>');
    const back = gridNotes(headEvents(track(`b: note("${text}")`), 2), 2).notes;
    expect(back.map(({ step, length, midi }) => ({ step, length, midi })).sort((a, b) => a.step - b.step)).toEqual(notes);
    expect(notesToMini([], 1)).toBe('~');
  });

  it('keeps a note held across a bar line', () => {
    const notes = [{ step: 12, length: 8, midi: 36 }];
    const text = notesToMini(notes, 2);
    expect(text).toBe('[~ ~ ~ c2 _ ~ ~ ~]/2');
    expect(gridNotes(headEvents(track(`b: note("${text}")`), 2), 2).notes.map(({ step, length }) => [step, length])).toEqual([[12, 8]]);
  });

  it('writes each bar as compactly as it stays exact', () => {
    expect(compactSteps('c2 _ _ _ ~ ~ ~ ~ c2 _ _ _ eb2 _ _ _'.split(' '))).toBe('c2 ~ c2 eb2');
    expect(compactSteps(['bb3', ...Array(15).fill('_')])).toBe('bb3');
    expect(compactSteps(Array(16).fill('~'))).toBe('~');
    expect(compactSteps('c2 _ _ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~'.split(' '))).toBe('c2 _ _ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~');
  });

  it('reads computed notes from an evaluated pattern', () => {
    const pattern = note(m('c3 [e3,g3]', 0));
    expect(patternNotes(pattern, 1).map((n) => [n.step, n.length, n.midi])).toEqual([
      [0, 8, 48],
      [8, 8, 52],
      [8, 8, 55],
    ]);
  });
});

describe('the piano roll', () => {
  it('edits written notes, draws at least two bars', () => {
    const r = rollData(track('bass: note("c2 eb2")'), new Map());
    expect(r).toMatchObject({ bars: 1, shown: 2, editable: true, lock: null });
    expect(r.notes.map((n) => noteName(n.midi))).toEqual(['c2', 'eb2']);
  });

  it('shows computed notes from the playing pattern, read-only, with chord names per bar', () => {
    const t = track('chords: chord("<Cm7 Fm7>").voicing()');
    expect(rollData(t, new Map())).toMatchObject({ notes: [], editable: false, lock: 'chord()' });
    const playing = new Map([['chords', note(m('<[c3,eb3] [f3,ab3]>', 0))]]);
    const r = rollData(t, playing);
    expect(r).toMatchObject({ bars: 2, editable: false, lock: 'chord()', labels: ['Cm7', 'Fm7'] });
    expect(r.notes).toHaveLength(4);
  });

  it('keeps notes off the grid read-only, saying why, and Make editable snaps them', () => {
    const r = rollData(track('b: note("c2 e2 g2")'), new Map());
    expect(r).toMatchObject({ editable: false, lock: 'off the 1/16 grid', snaps: true });
    expect(editableNotes(r)).toEqual([
      { step: 0, length: 5, midi: 36 },
      { step: 5, length: 6, midi: 40 },
      { step: 11, length: 5, midi: 43 },
    ]);
  });

  it('has nothing for Make editable to write before the track has played, or when a word is not a note', () => {
    expect(editableNotes(rollData(track('chords: chord("<Cm7 Fm7>").voicing()'), new Map()))).toBeNull();
    expect(editableNotes(rollData(track('b: note("c2 h2")'), new Map()))).toBeNull();
  });

  it('drags one note through its own atom only when that atom plays nothing else', () => {
    const single = rollData(track('b: note("c2 eb2")'), new Map()).notes;
    expect(noteEditKind(single, 0)).toBe('atom');
    const repeated = rollData(track('b: note("c2*4")'), new Map()).notes;
    expect(repeated).toHaveLength(4);
    expect(noteEditKind(repeated, 2)).toBe('rewrite');
    expect(noteEditKind(rollData(track('b: note("c2!4")'), new Map()).notes, 0)).toBe('rewrite');
  });
});
