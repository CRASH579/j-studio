import { EditorState, Prec } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { codeMarks, changedRanges, modelMarks, setModelMarks } from '../src/codeview.js';
import { parseSong } from '../src/model.js';

const edit = (doc, changes) => {
  const tr = EditorState.create({ doc }).update({ changes });
  return changedRanges(tr.changes, tr.newDoc).map(([a, b]) => tr.newDoc.sliceString(a, b));
};

describe('changedRanges', () => {
  it('flashes the whole token a panel rewrote', () => {
    const doc = 'kick: s("bd*4").gain(.9)';
    expect(edit(doc, { from: doc.indexOf('.9') + 1, to: doc.indexOf('.9') + 2, insert: '5' })).toEqual(['.5']);
    expect(edit(doc, { from: 0, to: 0, insert: '_' })).toEqual(['_kick:']); // the mock's token characters include ':' (bd:3)
  });

  it('flashes every range of a multi-range change', () => {
    const doc = 'a: note("c2 eb2")';
    const changes = [
      { from: doc.indexOf('c2'), to: doc.indexOf('c2') + 2, insert: 'd2' },
      { from: doc.indexOf('eb2'), to: doc.indexOf('eb2') + 3, insert: 'g2' },
    ];
    expect(edit(doc, changes)).toEqual(['d2', 'g2']);
  });
});

describe('modelMarks', () => {
  const CODE = `setcpm(30)
kick: s("bd ~ bd").gain(.9).lpf(sine.range(1,2)).room(.2, .3)
_hats: s("hh*4")
bass: note("c2 ~").s("sawtooth")`;
  const song = parseSong(CODE);
  const list = (set) => {
    const out = [];
    for (const c = set.iter(); c.value; c.next()) out.push({ from: c.from, to: c.to, cls: c.value.spec.class ?? c.value.spec.attributes?.class });
    return out;
  };
  const at = (marks, cls) => marks.filter((m) => m.cls?.split(' ').includes(cls));
  const slice = (m) => CODE.slice(m.from, m.to);

  it('marks each track line, label and mini-notation atom', () => {
    const marks = list(modelMarks(song, CODE, null));
    expect(at(marks, 'cm-trk')).toHaveLength(3);
    expect(at(marks, 'cm-lbl').map(slice)).toEqual(['kick', '_hats', 'bass']);
    expect(at(marks, 'cm-atom').map(slice)).toEqual(['bd', 'bd', 'hh', 'c2']); // the `*4` factor is not an atom
  });

  it('does not mark the number after * / ! or @ as an atom', () => {
    const code = 'a: s("bd*4 hh!2").n("c2@3")';
    const marks = list(modelMarks(parseSong(code), code, null));
    expect(at(marks, 'cm-atom').map((m) => code.slice(m.from, m.to))).toEqual(['bd', 'hh']);
    const c2 = 'a: note("c2@3 e3")';
    expect(at(list(modelMarks(parseSong(c2), c2, null)), 'cm-atom').map((m) => c2.slice(m.from, m.to))).toEqual(['c2', 'e3']);
  });

  it('marks a rest', () => {
    const marks = list(modelMarks(song, CODE, null));
    expect(at(marks, 'cm-rest').map(slice)).toEqual(['~', '~']);
  });

  it('marks muted and selected lines', () => {
    const marks = list(modelMarks(song, CODE, 'bass'));
    const lines = at(marks, 'cm-trk');
    expect(at(marks, 'mute')).toHaveLength(1);
    expect(at(marks, 'sel')).toHaveLength(1);
    expect(lines.find((m) => m.cls.includes('mute')).from).toBe(CODE.indexOf('_hats'));
    expect(lines.find((m) => m.cls.includes('sel')).from).toBe(CODE.indexOf('bass:'));
  });

  it('marks live numbers only on a one-argument control with a number', () => {
    const marks = list(modelMarks(song, CODE, null));
    expect(at(marks, 'cm-num-live').map(slice)).toEqual(['.9']);
  });

  it('leaves out atoms when the mini-notation does not parse, keeps line and label', () => {
    const bad = 'kick: s("bd [").gain(.9)';
    const marks = list(modelMarks(parseSong(bad), bad, null));
    expect(at(marks, 'cm-atom')).toHaveLength(0);
    expect(at(marks, 'cm-trk')).toHaveLength(1);
    expect(at(marks, 'cm-lbl')).toHaveLength(1);
  });

  it('does not throw on a zero-width label or argument', () => {
    const fake = {
      tracks: [{ name: 'k', color: '#fff', muted: false, line: { from: 0 }, label: { from: 0, to: 0 }, head: { str: null }, calls: [{ control: true, args: [{ from: 3, to: 3, number: 1 }] }] }],
    };
    const marks = list(modelMarks(fake, 'k: x', null));
    expect(at(marks, 'cm-lbl')).toHaveLength(0);
    expect(at(marks, 'cm-num-live')).toHaveLength(0);
    expect(at(marks, 'cm-trk')).toHaveLength(1);
  });

  it('drops marks past the end of a shorter document', () => {
    const state = EditorState.create({ doc: CODE, extensions: codeMarks });
    const shorter = state.update({ changes: { from: 20, to: CODE.length }, effects: setModelMarks.of(modelMarks(song, CODE, null)) }).state;
    const kept = list(shorter.field(codeMarks[1]));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((m) => m.to <= shorter.doc.length)).toBe(true);
  });
});

// CodeMirror nests a mark from a higher-precedence source inside one from a lower source, and sources are listed
// highest first. The syntax highlighter (Prec.high) colours the span around the text; if our marks were outside it
// their colour would be overridden by the token colour (the label showed no track colour in the app). Ours must
// come before it in the list, i.e. sit closer to the text.
describe('mark nesting', () => {
  it('our marks sit inside the syntax highlighter spans', () => {
    const syntax = Decoration.set([Decoration.mark({ class: 'token' }).range(0, 1)]); // stands for the highlighter's
    const state = EditorState.create({ doc: 'x', extensions: [Prec.high(EditorView.decorations.of(syntax)), codeMarks] });
    const sources = state.facet(EditorView.decorations);
    expect(sources).toContain(syntax);
    for (const f of codeMarks.slice(1)) expect(sources.indexOf(state.field(f))).toBeLessThan(sources.indexOf(syntax));
  });
});
