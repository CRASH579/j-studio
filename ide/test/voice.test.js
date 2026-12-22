import { note } from '@strudel/core';
import { m } from '@strudel/mini';
import { getSound, registerSound } from 'superdough';
import { describe, expect, it } from 'vitest';
import { HELD, heldValue, release, soundOf } from '../src/voice.js';

// A sound like superdough's synths: its handle's node carries the envelope's gain.
function fakeSound(name) {
  const calls = [];
  const gain = {
    value: 0.7,
    cancelScheduledValues: (t) => calls.push(['cancel', t]),
    setValueAtTime: (v, t) => calls.push(['set', v, t]),
    linearRampToValueAtTime: (v, t) => calls.push(['ramp', v, t]),
  };
  const source = { stop: (t) => calls.push(['source stop', t]) };
  registerSound(name, async (t, value) => {
    calls.push(['start', t, value.s, value.note]);
    return { node: { gain }, stop: (end) => calls.push(['stop', end]), nodes: { source: [source] } };
  });
  return calls;
}

describe('held Keys notes', () => {
  it('play the real sound through the wrapper and release on key-up', async () => {
    const calls = fakeSound('fake_saw');
    const value = heldValue({ s: 'saw', bank: 'fake', lpf: 800 }, 48, 0.8, 'k:a');
    expect(value).toMatchObject({ s: HELD, ideSound: 'fake_saw', note: 48, velocity: 0.8, lpf: 800 });
    await getSound(HELD).onTrigger(1, { ...value, release: 0.2 }, () => {});
    release('k:a', 3);
    expect(calls).toEqual([
      ['start', 1, 'fake_saw', 48],
      ['cancel', 3],
      ['set', 0.7, 3],
      ['ramp', 0, 3.2],
      ['stop', 3.2],
      ['source stop', 3.2],
    ]);
  });

  it('releases a note whose key went up before its sound started', async () => {
    const calls = fakeSound('fake_slow');
    const value = heldValue({ s: 'fake_slow' }, 50, 1, 'm:50');
    release('m:50', 2); // key-up first
    await getSound(HELD).onTrigger(3, value, () => {});
    expect(calls.slice(0, 2)).toEqual([['start', 3, 'fake_slow', 50], ['cancel', 3]]); // released from its start
  });
});

describe('the sound Keys play', () => {
  it('is what the track plays in the bar being heard, without its notes', () => {
    const pattern = note(m('<c2 eb2>', 0)).s(m('<sawtooth square>', 0)).lpf(600);
    expect(soundOf(pattern, 0)).toEqual({ s: 'sawtooth', cutoff: 600 });
    expect(soundOf(pattern, 3)).toEqual({ s: 'square', cutoff: 600 });
    expect(soundOf(note(m('~', 0)), 0)).toBeNull();
  });
});
