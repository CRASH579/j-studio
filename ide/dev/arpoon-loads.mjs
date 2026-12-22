// Which sample files the `arpoon` tune (strudel/website/src/repl/tunes.mjs) first needs after bar 8: the files an
// 8-bar preload leaves to load during playback. Evaluates the tune with
// Strudel's own repl, as the IDE does, and asks superdough's sampler which file each event plays.
// Run from ide/: node dev/arpoon-loads.mjs (it loads itself again through Vite, which resolves Strudel's
// audio worklet imports).
const BARS = 32; // the default @bars preload

if (!import.meta.env) {
  const { createServer } = await import('vite');
  const server = await createServer({ appType: 'custom', server: { middlewareMode: true, hmr: false } });
  await server.ssrLoadModule('/dev/arpoon-loads.mjs');
} else {
  const { evalScope, repl } = await import('@strudel/core');
  const { transpiler } = await import('@strudel/transpiler');
  const { getSampleInfo, getSound, samples } = await import('superdough');
  const { arpoon } = await import('../../strudel/website/src/repl/tunes.mjs');
  await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'), import('superdough'));
  await samples('https://strudel.b-cdn.net/piano.json', 'https://strudel.b-cdn.net/piano/', { prebake: true }); // as sounds.js
  const { evaluate, scheduler } = repl({ transpiler, onSchedule: () => {}, getTime: () => 0 });
  const pattern = await evaluate(arpoon, false);
  if (!pattern) throw new Error('arpoon did not evaluate');

  const first = new Map(); // file -> { bar, note }
  for (const hap of pattern.queryArc(0, BARS, { _cps: scheduler.cps })) {
    const sound = hap.hasOnset() && getSound(hap.value.s ?? '');
    if (sound?.data?.type !== 'sample') continue;
    const { url } = getSampleInfo(hap.value, sound.data.samples);
    const bar = Math.floor(hap.whole.begin.valueOf());
    if (!first.has(url) || first.get(url).bar > bar) first.set(url, { bar, note: `${hap.value.s} ${Number(hap.value.note).toFixed(1)}` });
  }
  const late = [...first].filter(([, f]) => f.bar >= 8).sort((a, b) => a[1].bar - b[1].bar);
  console.log(`${first.size} sample files in bars 1-${BARS}; ${late.length} first needed after bar 8:`);
  for (const [url, { bar, note }] of late) console.log(`  bar ${bar + 1}: ${url.split('/').pop()} (${note})`);
  process.exit(0);
}
