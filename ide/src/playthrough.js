import * as allTunes from '../../strudel/website/src/repl/tunes.mjs';
import { repl } from '@strudel/core';
import { transpiler } from '@strudel/transpiler';
import { getAudioContext, initAudio, webaudioOutput } from '@strudel/webaudio';
import { loadStrudel } from './strudel.js';

const SECONDS_PER_TUNE = 30;
const engine = navigator.userAgent.includes('Chrome') ? 'chrome' : 'webkit';
const only = new URLSearchParams(location.search).get('only')?.split(',');
const names = Object.keys(allTunes).filter((name) => !only || only.includes(name));
const status = document.getElementById('status');
const post = (entry) =>
  fetch('/__m0/log', {
    method: 'POST',
    body: JSON.stringify({ ...entry, engine, at: new Date().toISOString() }),
  });

let current = null;
document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'g' && current) {
    post({ kind: 'glitch', tune: current });
    status.textContent += '\nglitch marked';
  }
});

document.getElementById('start').addEventListener('click', async (event) => {
  event.currentTarget.disabled = true;
  try {
    // Resume explicitly: superdough's initAudio never resumes, because its guard
    // `(!audioCtx) instanceof OfflineAudioContext` is always false (superdough.mjs:304).
    await getAudioContext().resume();
    await initAudio({});
    await loadStrudel();
    const player = repl({ transpiler, onSchedule: webaudioOutput, getTime: () => getAudioContext().currentTime });
    for (const [i, name] of names.entries()) {
      current = name;
      status.textContent = `${i + 1}/${names.length}  ${name}\nG = glitch`;
      player.setCps(0.5);
      await player.evaluate(allTunes[name]);
      const ctx = getAudioContext();
      const error = player.state.evalError;
      post({
        kind: error ? 'eval-error' : 'playing',
        tune: name,
        error: error?.message,
        ctxState: ctx.state,
        baseLatency: ctx.baseLatency,
      });
      await new Promise((resolve) => setTimeout(resolve, SECONDS_PER_TUNE * 1000));
      player.stop();
    }
    current = null;
    status.textContent = 'done';
    post({ kind: 'playthrough-done', tunes: names.length });
  } catch (err) {
    status.textContent = `error: ${err.message}`;
    post({ kind: 'playthrough-error', tune: current, error: err.message });
  }
});
