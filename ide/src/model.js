// The song as the panels see it: tracks, their settings and notes, each with its exact range in the code.
// Parsed with acorn, the parser Strudel's own transpiler uses (@strudel/transpiler transpiler.mjs:45).
// Pure: no evaluation, so it follows every keystroke.
import { m, mini2ast } from '@strudel/mini';
import { parse } from 'acorn';
import { getControlName, isControlName } from '@strudel/core';

// Mixer settings close a track's line in this order.
export const MIXER = ['gain', 'pan'];

const PALETTE = ['#e0705a', '#b48ee0', '#7fc39a', '#56a8e0', '#e07fae', '#5cc8c0', '#8fa3e8', '#a8c76a', '#c99a7a', '#7fb2c9', '#c58fb8', '#d0b45c'];
export const trackColor = (index) => PALETTE[index % PALETTE.length];

// A string literal mini-notation can live in: "double quotes" or a `backtick` without ${}.
function miniString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string' && node.raw[0] === '"') {
    return { from: node.start + 1, to: node.end - 1, text: node.value };
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return { from: node.start + 1, to: node.end - 1, text: node.quasis[0].value.raw };
  }
  return null;
}

function argOf(node, code) {
  const number =
    node.type === 'Literal' && typeof node.value === 'number'
      ? node.value
      : node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal' && typeof node.argument.value === 'number'
        ? -node.argument.value
        : null;
  return { from: node.start, to: node.end, text: code.slice(node.start, node.end), number, str: miniString(node) };
}

// `a.b(x).c(y)` -> the head expression `a` and the calls [b(x), c(y)] in source order.
function flatten(expr, code) {
  const calls = [];
  let node = expr;
  while (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed) {
    const name = node.callee.property.name;
    calls.unshift({
      name,
      control: isControlName(name) ? getControlName(name) : null,
      from: node.callee.object.end, // includes the dot and any line break before it
      to: node.end,
      args: node.arguments.map((a) => argOf(a, code)),
      shared: false, // true once the call is taken from a variation constant
    });
    node = node.callee.object;
  }
  return { head: node, calls };
}

function headOf(node) {
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
    return { fn: node.callee.name, from: node.start, to: node.end, str: miniString(node.arguments[0]) };
  }
  return { fn: null, from: node.start, to: node.end, str: null };
}

// Parses a song. On a syntax error returns { error } and no tracks; the caller keeps showing the last good model.
export function parseSong(code) {
  let ast;
  try {
    ast = parse(code, { ecmaVersion: 2022, allowAwaitOutsideFunction: true });
  } catch (err) {
    return { error: { message: err.message, at: err.pos ?? 0 }, tracks: [], consts: {}, bpm: null, fixedTempo: false, insert: null };
  }
  const consts = {};
  const tracks = [];
  let bpm = null;
  let fixedTempo = false;
  const lineStart = (pos) => code.lastIndexOf('\n', pos - 1) + 1;
  for (const stmt of ast.body) {
    if (stmt.type === 'VariableDeclaration') {
      for (const d of stmt.declarations) {
        if (d.id.type !== 'Identifier' || !d.init) continue;
        const { head, calls } = flatten(d.init, code);
        consts[d.id.name] = { name: d.id.name, from: stmt.start, to: stmt.end, end: d.init.end, head: headOf(head), calls };
      }
    } else if (stmt.type === 'ExpressionStatement' && isTempoCall(stmt.expression)) {
      // setcpm/setCpm with N/4 is editable at N; any other argument, and every cps form, makes the tempo box read-only
      const cpm = /^set[cC]pm$/.test(stmt.expression.callee.name);
      bpm = cpm ? bpmOf(stmt.expression.arguments[0]) : null;
      fixedTempo = bpm === null;
    } else if (stmt.type === 'LabeledStatement' && !stmt.label.name.includes('$') && // a label with $ is anonymous in Strudel (core/repl.mjs:190), not a named track
       stmt.body.type === 'ExpressionStatement') {
      const expr = stmt.body.expression;
      const { head, calls } = flatten(expr, code);
      const label = stmt.label.name;
      const muted = label !== label.replace(/^_+|_+$/g, '');
      const track = {
        name: label.replace(/^_+|_+$/g, ''),
        muted,
        // Strudel solos every label longer than one character that starts with "S" (core/repl.mjs:257)
        codeSolo: !muted && label.length > 1 && label.startsWith('S'),
        color: trackColor(tracks.length),
        label: { from: stmt.label.start, to: stmt.label.end },
        line: { from: lineStart(stmt.start), to: stmt.end },
        end: expr.end,
        head: headOf(head),
        ref: null, // the variation the line points at, if any
        calls,
      };
      const variation = head.type === 'Identifier' ? consts[head.name] : null;
      if (variation) {
        track.ref = { name: head.name, from: head.start, to: head.end };
        track.head = variation.head;
        track.calls = [...variation.calls.map((c) => ({ ...c, shared: true })), ...calls];
      }
      tracks.push(track);
    }
  }
  const firstTrack = ast.body.find((s) => s.type === 'LabeledStatement');
  const firstCode = ast.body[0];
  return {
    error: null,
    tracks,
    consts,
    bpm,
    fixedTempo,
    insert: {
      variation: firstTrack ? lineStart(firstTrack.start) : code.length, // const lines go above the tracks
      tempo: firstCode ? lineStart(firstCode.start) : code.length, // setcpm goes below the header
    },
  };
}

// Strudel's four tempo functions (core/repl.mjs:228-231)
const isTempoCall = (e) => e.type === 'CallExpression' && e.callee.type === 'Identifier' && /^set[cC]p[ms]$/.test(e.callee.name) && e.arguments.length === 1;

// setcpm(124/4) -> 124, editable at the numerator. Any other argument: no editable tempo.
function bpmOf(arg) {
  if (arg.type === 'BinaryExpression' && arg.operator === '/' && arg.left.type === 'Literal' && typeof arg.left.value === 'number' && arg.right.value === 4) {
    return { value: arg.left.value, from: arg.left.start, to: arg.left.end };
  }
  return null;
}

const canonical = (name) => (isControlName(name) ? getControlName(name) : name);

// The last call to a control (aliases count: .lpf and .cutoff are one control, Strudel's `cutoff`).
export function lastCall(track, name) {
  const control = canonical(name);
  return track.calls.findLast((c) => c.control === control);
}

// Where a new `.control(…)` goes: mixer controls in MIXER order at the end of the line, other settings
// before the mixer calls that close the line.
export function insertPoint(track, name) {
  const control = canonical(name);
  // Only the line's own calls: a variation's constant is shared, so edits never land inside it.
  const own = track.calls.filter((c) => !c.shared);
  let run = own.length; // start of the trailing run of mixer calls
  while (run > 0 && MIXER.includes(own[run - 1].control)) run--;
  const mixerAt = MIXER.indexOf(control);
  const tail = own.slice(run);
  const before = mixerAt < 0 ? tail[0] : tail.find((c) => MIXER.indexOf(c.control) > mixerAt);
  return before ? before.from : track.end;
}

// The Tracks fader's range (the mock's), and a track's fader: its number, whether it is written in the code,
// whether it can move (a computed `.gain(sine)` cannot).
export const GAIN = { min: 0, max: 1.2, def: 1 };
export function gainOf(track) {
  const call = lastCall(track, 'gain');
  const arg = call?.args.length === 1 ? call.args[0] : null;
  if (!call) return { value: GAIN.def, written: false, editable: true, arg: null };
  // A gain from the shared constant shows its value, but the fader writes its own .gain on the track's line.
  // A computed shared gain (gain(sine)) stays read-only.
  if (call.shared) return { value: arg?.number ?? GAIN.def, written: true, editable: arg?.number != null, arg: null };
  if (arg?.number != null) return { value: arg.number, written: true, editable: true, arg };
  return { value: GAIN.def, written: true, editable: false, arg: null };
}

const NOTE_CONTROLS = new Set(['note', 'n', 'freq']);

function walkMini(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.type_) visit(node);
  for (const value of Object.values(node)) walkMini(value, visit);
}

// True when mini-notation picks at random (`?`, `|`): what it plays is not what is written.
export function isRandom(text) {
  let random = false;
  walkMini(mini2ast(`"${text}"`), (n) => {
    if (n.arguments_?.alignment === 'rand' || n.options_?.ops?.some((op) => op.type_ === 'degradeBy')) random = true;
  });
  return random;
}

// Why a track's notes or steps are not editable as written, or null when they are. The reason is the code
// that computes them (`.voicing()`, `chord()`, `?`), shown next to the lock.
export function computedBy(track) {
  const { head } = track;
  if (!head.str) return head.fn ? `${head.fn}()` : 'code';
  if (!['note', 's', 'sound'].includes(head.fn)) return `${head.fn}()`;
  const call = track.calls.find((c) => !c.control || NOTE_CONTROLS.has(c.control));
  if (call) return `.${call.name}()`;
  try {
    return isRandom(head.str.text) ? '?' : null;
  } catch {
    return 'mini-notation';
  }
}

// The sound names a track plays and its bank: from an s()/sound() head, else from its .s() call.
export function trackSounds(track) {
  const bank = lastCall(track, 'bank')?.args[0];
  const source = ['s', 'sound'].includes(track.head.fn) ? track.head.str : lastCall(track, 's')?.args[0]?.str;
  const names = new Set();
  if (source) {
    try {
      // what the mini-notation plays over 8 bars; `hh:2` plays ['hh', 2]
      for (const hap of m(source.text, 0).queryArc(0, 8)) names.add(String([hap.value].flat()[0]));
    } catch {
      // unparsable mini-notation: no sounds
    }
  }
  return { names: [...names], bank: bank?.str?.text ?? null };
}

// A drum track is one whose every sound is a drum-machine sample (Strudel's sound map tags them,
// ide/src/sounds.js `tag: 'drum-machines'`), never decided by its name.
// `lookup` is superdough's getSound.
export function isDrumTrack(track, lookup) {
  const { names, bank } = trackSounds(track);
  return names.length > 0 && names.every((s) => lookup(bank ? `${bank}_${s}` : s)?.data?.tag === 'drum-machines');
}
