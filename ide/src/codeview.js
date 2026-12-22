// The code editor's look and its live marks: the mock's syntax colours, each track's colour in the gutter,
// label and mini-notation, numbers the panels move, what is playing now, and a flash where a panel just
// rewrote the code (ide/mock.html). CodeMirror extensions added to Strudel's own editor.
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { getLeafLocations } from '@strudel/mini';
import { tags as t } from '@lezer/highlight';

export const theme = [
  EditorView.theme(
    {
      '&': { color: 'var(--tx)', backgroundColor: 'var(--bg-ed)' },
      '.cm-content': { caretColor: 'var(--acc)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--acc)', borderLeftWidth: '2px' },
      '.cm-gutters': { backgroundColor: 'var(--bg-ed)', color: 'var(--tx-3)' },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection': {
        background: 'rgba(232,176,74,.24) !important',
      },
    },
    { dark: true },
  ),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#8e9bb0' },
      { tag: t.number, color: '#ecdfc6' },
      { tag: [t.string, t.special(t.string)], color: '#7a7f87' },
      { tag: [t.comment, t.lineComment, t.blockComment], color: '#565b62' },
      { tag: [t.keyword, t.definitionKeyword, t.operator, t.punctuation, t.bracket], color: 'var(--tx-2)' },
      { tag: [t.variableName, t.definition(t.variableName), t.propertyName, t.labelName], color: 'var(--tx)' },
    ]),
  ),
];

const tc = (color) => ({ style: `--tc:${color}` });

// Marks derived from the song model: rebuilt on every change of the code.
export const setModelMarks = StateEffect.define();
// What plays now, in editor positions: [{ from, to, color }].
export const setActive = StateEffect.define();
// Ranges a panel just rewrote, and the number under the pointer of a knob or fader.
export const setFlash = StateEffect.define();
export const setHover = StateEffect.define();

const field = (effect, build) =>
  StateField.define({
    create: () => Decoration.none,
    update(value, tr) {
      value = value.map(tr.changes);
      for (const e of tr.effects) if (e.is(effect)) value = build(e.value, tr.state);
      return value;
    },
    // CodeMirror nests a higher-precedence mark inside a lower one. The syntax highlighter (Prec.high) colours the
    // innermost span, so at default precedence its colour beat ours; Prec.highest puts our marks closest to the text.
    provide: (f) => Prec.highest(EditorView.decorations.from(f)),
  });

// Track lines, labels, atoms and panel-bound numbers for a parsed song.
export function modelMarks(song, code, selected) {
  const marks = [];
  for (const track of song.tracks) {
    const cls = `cm-trk${track.muted ? ' mute' : ''}${track.name === selected ? ' sel' : ''}`;
    marks.push(Decoration.line({ attributes: { class: cls, ...tc(track.color) } }).range(track.line.from));
    if (track.label.to > track.label.from) {
      marks.push(Decoration.mark({ class: 'cm-lbl', attributes: tc(track.color) }).range(track.label.from, track.label.to));
    }
    const str = track.head.str;
    if (str && str.to > str.from) {
      try {
        for (const [from, to] of getLeafLocations(`"${str.text}"`, str.from - 1)) {
          if (to <= from) continue;
          const text = code.slice(from, to);
          if (/^\d+(\.\d+)?$/.test(text) && '*/!@'.includes(code[from - 1])) continue; // a factor (`bd*4`), not an atom
          const rest = ['~', '-', '_'].includes(text);
          marks.push(Decoration.mark({ class: rest ? 'cm-rest' : 'cm-atom', attributes: tc(track.color) }).range(from, to));
        }
      } catch {
        // half-typed mini-notation: no atom marks until it parses
      }
    }
    for (const call of track.calls) {
      const arg = call.args[0];
      if (call.control && call.args.length === 1 && arg.number !== null && arg.to > arg.from) {
        marks.push(Decoration.mark({ class: 'cm-num-live' }).range(arg.from, arg.to));
      }
    }
  }
  return Decoration.set(marks, true);
}

export const codeMarks = [
  Prec.high(theme),
  field(setModelMarks, (marks, state) => marks.update({ filter: (from, to) => to <= state.doc.length })),
  field(setActive, (ranges, state) =>
    Decoration.set(
      ranges
        .filter((r) => r.to > r.from && r.to <= state.doc.length)
        .map((r) => Decoration.mark({ class: 'cm-on', attributes: tc(r.color) }).range(r.from, r.to)),
      true,
    ),
  ),
  field(setFlash, (ranges, state) =>
    Decoration.set(
      ranges.filter(([a, b]) => b > a && b <= state.doc.length).map(([a, b]) => Decoration.mark({ class: 'cm-fl' }).range(a, b)),
      true,
    ),
  ),
  field(setHover, (range, state) =>
    range && range.to <= state.doc.length ? Decoration.set([Decoration.mark({ class: 'cm-hov' }).range(range.from, range.to)]) : Decoration.none,
  ),
];

// The ranges a set of changes wrote, widened to whole tokens (the mock's flash).
export function changedRanges(changes, doc) {
  const out = [];
  changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
    let a = fromB;
    let b = Math.max(toB, fromB + 1);
    const text = doc.toString();
    while (a > 0 && /[\w.#^~:]/.test(text[a - 1])) a--;
    while (b < text.length && /[\w.#^~:]/.test(text[b])) b++;
    out.push([a, Math.min(b, text.length)]);
  });
  return out;
}
