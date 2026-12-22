// Checker/parity pages only: setAudioContext() closes any live AudioContext (superdough/audioContext.mjs),
// repl.evaluate() rebinds the global time functions, and the shared evaluator is not reentrant -
// never call these from the live editor page.
// Offline rendering to raw PCM. Adapted from renderPatternAudio + scheduleHapsChunk in
// strudel/packages/webaudio/webaudio.mjs (commit 530e963, AGPL-3.0-or-later): returns the
// samples instead of downloading a WAV, and leaves the global audio context reset afterwards.
import { repl } from '@strudel/core';
import { transpiler } from '@strudel/transpiler';
import {
  initAudio,
  resetGlobalEffects,
  setAudioContext,
  setSuperdoughAudioController,
  superdough,
  webaudioOutput,
} from '@strudel/webaudio';
import { SuperdoughAudioController } from 'superdough/superdoughoutput.mjs';

// One repl for all evaluations: each repl builds a scheduler clock on creation (core/cyclist.mjs:43).
let evaluator;

// Evaluates Strudel code without starting playback. Throws the evaluation error, if any.
// Tempo resets to Strudel's default (0.5 cps) first, so a tune without setcps/setcpm
// does not inherit the previous tune's tempo.
export async function evaluateCode(code) {
  evaluator ??= repl({ transpiler, onSchedule: webaudioOutput, getTime: () => 0 });
  evaluator.setCps(0.5);
  const pattern = await evaluator.evaluate(code, false);
  if (evaluator.state.evalError) throw evaluator.state.evalError; // state is updated in place (core/repl.mjs:57)
  return { pattern, cps: evaluator.scheduler.cps };
}

// Renders cycles [0, cycles) of a pattern offline. Per-event sound errors are collected, not thrown,
// matching Strudel's own export (one bad sample must not abort the render).
export async function renderToPcm(pattern, cps, cycles, sampleRate = 48000) {
  // Deliberately the whole-render path: all haps are scheduled before startRendering(). Strudel's own
  // export uses chunked suspend/resume when available (webaudio.mjs:59-63); this runs identical scheduling
  // code in every engine with no suspend/resume timing, at the cost of possibly differing from that
  // export for graph-state-dependent controls like `cut`.
  const ctx = new OfflineAudioContext(2, Math.ceil((cycles / cps) * sampleRate), sampleRate);
  setAudioContext(ctx);
  setSuperdoughAudioController(new SuperdoughAudioController(ctx));
  const errors = new Set();
  try {
    await initAudio({});
    const haps = pattern
      .queryArc(0, cycles, { _cps: cps })
      .filter((hap) => hap.hasOnset())
      .sort((a, b) => a.whole.begin.valueOf() - b.whole.begin.valueOf());
    for (const hap of haps) {
      hap.ensureObjectValue();
      const t = hap.whole.begin.valueOf() / cps;
      try {
        await superdough(hap.value, t, hap.duration / cps, cps, t);
      } catch (err) {
        errors.add(err.message);
      }
    }
    const rendered = await ctx.startRendering();
    return {
      channels: [rendered.getChannelData(0), rendered.getChannelData(1)],
      sampleRate,
      errors: [...errors],
    };
  } finally {
    setAudioContext(null);
    setSuperdoughAudioController(null);
    resetGlobalEffects();
  }
}
