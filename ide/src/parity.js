import * as tunes from '../../strudel/website/src/repl/tunes.mjs';
import { evaluateCode, renderToPcm } from './render.js';
import { seededRandom } from './seeded-random.js';
import { loadStrudel } from './strudel.js';
import { encodeWavFloat32 } from './wav.js';

const CYCLES = 8;
const engine = navigator.userAgent.includes('Chrome') ? 'chrome' : 'webkit';
const record = (entry) =>
  fetch('/__m0/log', { method: 'POST', body: JSON.stringify({ kind: 'render', engine, ...entry, at: new Date().toISOString() }) });
const log = (line) => {
  document.getElementById('log').textContent += `${line}\n`;
};

async function main() {
  await loadStrudel();
  log(`engine: ${engine}`);
  for (const [name, code] of Object.entries(tunes)) {
    const realRandom = Math.random;
    // superdough builds reverb impulses and noise from Math.random; seed it so engines render alike.
    Math.random = seededRandom(1);
    try {
      const { pattern, cps } = await evaluateCode(code);
      const { channels, sampleRate, errors } = await renderToPcm(pattern, cps, CYCLES);
      const res = await fetch(`/__m0/render?engine=${engine}&name=${name}`, {
        method: 'POST',
        body: encodeWavFloat32(channels, sampleRate),
      });
      if (!res.ok) throw new Error(`save failed: ${res.status} ${await res.text()}`);
      log(`ok    ${name}${errors.length ? `  (${errors.length} sound errors, first: ${errors[0]})` : ''}`);
      await record({ tune: name, ok: true, errors });
    } catch (err) {
      log(`FAIL  ${name}: ${err.message}`);
      await record({ tune: name, ok: false, errors: [], error: err.message });
    } finally {
      Math.random = realRandom;
    }
  }
  log('done');
  await fetch('/__m0/log', {
    method: 'POST',
    body: JSON.stringify({ kind: 'parity-done', engine, at: new Date().toISOString() }),
  });
}

main();
