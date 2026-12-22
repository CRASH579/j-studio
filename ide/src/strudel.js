// Loads Strudel's modules into the eval scope and registers the default sounds, once per page.
// Resolves to the sound banks that failed to load (sounds.js), for the status line.
import { evalScope } from '@strudel/core';
import { ideLive, ideTrack } from './live.js'; // also registers the live-number transpiler plugin
import { loadSounds } from './sounds.js';
import '../../strudel/website/src/repl/piano.mjs';

let loading;

export function loadStrudel() {
  loading ??= Promise.all([
    evalScope(
      import('@strudel/core'),
      import('@strudel/mini'),
      import('@strudel/tonal'),
      import('@strudel/webaudio'),
      import('@strudel/draw'),
      import('@strudel/edo'),
      import('@strudel/xen'),
      import('@strudel/soundfonts'),
      import('@strudel/codemirror'),
      { ideLive, ideTrack },
    ),
    loadSounds(),
  ]).then(([, failed]) => failed);
  return loading;
}
