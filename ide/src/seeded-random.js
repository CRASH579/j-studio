// Deterministic Math.random replacement (mulberry32). Used so offline renders are reproducible:
// superdough builds reverb impulses and noise buffers from Math.random (reverbGen.mjs:134, noise.mjs).
export function seededRandom(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
