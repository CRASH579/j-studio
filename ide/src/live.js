// Live numbers and track capture, added to Strudel's transpiler as a plugin (no change to the clone).
// A panel drag rewrites a number in the code AND sets a live value that the playing pattern reads at query
// time, so the next scheduler tick hears it without re-evaluating. This is the mechanism of Strudel's own
// slider(): strudel/packages/transpiler/plugin-widgets.mjs (sliderWithLocation) and
// strudel/packages/codemirror/slider.mjs (sliderWithID: `ref(() => sliderValues[id])`), 530e963, AGPL-3.0-or-later.
// The code keeps plain numbers: only the transpiled output carries ideLive(...).
import { getControlName, isControlName, ref, reify } from '@strudel/core';
import { registerTranspilerPlugin } from '@strudel/transpiler';

// Live values of the playing evaluation. Each evaluation stages its own map (beginTracks) and it replaces this
// one only when the evaluation succeeds (endTracks), so a failed or still-running evaluation never changes
// what the playing pattern reads. `let` + ES live bindings: importers writing liveValues[id] hit the current map.
export let liveValues = {};
let staging = liveValues;
export const soloed = new Set(); // solo is never saved in the song

// Track name -> its pattern in the playing code (muted tracks too, so their lanes still show).
// Filled during an evaluation and swapped in only when it succeeds.
let collecting = new Map();
let playing = new Map();
export const trackPatterns = () => playing;
export const beginTracks = () => {
  collecting = new Map();
  staging = {};
};
export const endTracks = () => {
  playing = collecting;
  liveValues = staging;
};

export const trackName = (label) => label.replace(/^_+|_+$/g, '');

export function ideLive(id, value) {
  const values = staging;
  values[id] = value;
  return ref(() => values[id]);
}

export function ideTrack(label, pattern) {
  const pat = reify(pattern);
  // `$` labels are anonymous in Strudel (core/repl.mjs:190): never a track, and silent while anything is soloed.
  if (label.includes('$')) return pat.filterHaps(() => soloed.size === 0);
  const name = trackName(label);
  collecting.set(name, pat);
  return pat.filterHaps(() => soloed.size === 0 || soloed.has(name));
}

const literal = (value) => ({ type: 'Literal', value, raw: typeof value === 'string' ? `'${value}'` : String(value) });
const call = (name, args) => ({ type: 'CallExpression', callee: { type: 'Identifier', name }, arguments: args, optional: false });

const isNumberLiteral = (node) => node.type === 'Literal' && typeof node.value === 'number';
const isNumber = (node) =>
  isNumberLiteral(node) || (node.type === 'UnaryExpression' && node.operator === '-' && isNumberLiteral(node.argument));

// `.gain(.8)`: the only argument of a Strudel control method, as a plain number.
function isLiveNumber(node, parent, prop) {
  return (
    prop === 'arguments' &&
    parent?.type === 'CallExpression' &&
    parent.arguments.length === 1 &&
    parent.callee.type === 'MemberExpression' &&
    !parent.callee.computed &&
    isControlName(parent.callee.property.name) &&
    isNumber(node)
  );
}

export const livePlugin = {
  walk: (context) => ({
    enter(node, parent, prop) {
      if (node.type === 'LabeledStatement' && node.body.type === 'ExpressionStatement') {
        // `kick: x` -> `kick: ideTrack('kick', x)` (`$:` lines too, for solo only); the transpiler then turns the label into .p('kick').
        node.body.expression = call('ideTrack', [literal(node.label.name), node.body.expression]);
        return;
      }
      if (!isLiveNumber(node, parent, prop)) return;
      context.liveSlots ??= [];
      const id = `live_${node.start}`;
      context.liveSlots.push({ id, from: node.start, to: node.end, control: getControlName(parent.callee.property.name) });
      this.replace(call('ideLive', [literal(id), node])); // escodegen cannot print a negative Literal, so keep the node
      this.skip();
    },
  }),
};

registerTranspilerPlugin(livePlugin);
