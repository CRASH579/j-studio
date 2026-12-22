// Keys notes that sound for as long as the key is held. superdough needs a note's length when it starts it, so
// a Keys note starts with a long hold through a wrapper sound, registered with superdough's own registerSound:
// it plays the track's real sound and keeps the handle that sound returns ({ node, stop }, as superdough's
// polyphony limiter uses it, superdough.mjs:547-555). On key-up the note's envelope is cut short: its gain
// automation is cancelled, it ramps down over the release, then the source stops.
import { getSound, registerSound } from 'superdough';

export const HELD = 'ide_held'; // the wrapper's sound name
export const HOLD_S = 30; // the length handed to superdough; a key is released long before
const handles = new Map(); // voice id -> handle, or a release time waiting for it
const released = new Map();

registerSound(
  HELD,
  async (t, value, onended, cps) => {
    const real = getSound(value.ideSound);
    if (!real) throw new Error(`sound ${value.ideSound} not found`);
    const handle = await real.onTrigger(t, { ...value, s: value.ideSound }, onended, cps);
    if (handle) {
      handles.set(value.ideVoice, { handle, t, release: value.release ?? 0.01 });
      if (released.has(value.ideVoice)) release(value.ideVoice, released.get(value.ideVoice));
    }
    return handle;
  },
  { type: 'synth' },
);

// The sound a track plays now, as a value superdough plays: its first event in bar `bar` (else bar 0), without
// its notes. Null when the track plays nothing.
export function soundOf(pattern, bar) {
  const first = (from) => pattern.queryArc(from, from + 1).find((h) => h.hasOnset());
  const hap = first(bar) ?? first(0);
  if (!hap) return null;
  const { note, n, freq, ...sound } = hap.value;
  return sound;
}

// The value superdough plays for a held Keys note: the track's sound (an event value without its notes) at
// `midi`, through the wrapper. `id` names this one note for its release.
export function heldValue(sound, midi, velocity, id) {
  const { bank, s, ...rest } = sound;
  released.delete(id);
  return { ...rest, s: HELD, ideSound: bank ? `${bank}_${s}` : s, ideVoice: id, note: midi, velocity };
}

// Key-up: ramps the voice down over its release from audio time `now` (or its start, if later), then stops it.
export function release(id, now) {
  const voice = handles.get(id);
  if (!voice) {
    released.set(id, now); // its sound is still loading: release it as soon as it starts
    return;
  }
  handles.delete(id);
  released.delete(id);
  const { handle, t, release: seconds } = voice;
  const from = Math.max(now, t);
  const end = from + Math.max(seconds, 0.01);
  const gain = handle.node?.gain;
  if (gain) {
    gain.cancelScheduledValues(from);
    gain.setValueAtTime(gain.value, from);
    gain.linearRampToValueAtTime(0, end);
  }
  handle.stop?.(end);
  for (const source of handle.nodes?.source ?? []) source.stop?.(end); // a soundfont's stop() does nothing
}
