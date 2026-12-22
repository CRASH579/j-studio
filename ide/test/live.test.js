import * as core from '@strudel/core';
import * as mini from '@strudel/mini';
import { transpiler } from '@strudel/transpiler';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { beginTracks, endTracks, ideLive, ideTrack, liveValues, soloed, trackName, trackPatterns } from '../src/live.js';

const SONG = `setcpm(120/4)
kick: s("bd*4").gain(.8)
_hats: s("hh*8").gain(.5).pan(-.25)
bass: note("c2 eb2").s("sawtooth").lpf(600).fast(2)`;

let meta;
const strudel = core.repl({
  transpiler,
  getTime: () => 0,
  onSchedule: () => {},
  beforeEval: beginTracks,
  afterEval: (o) => {
    endTracks();
    meta = o.meta;
  },
});
const evaluate = (code) => strudel.evaluate(code, false);
beforeAll(() => core.evalScope(core, mini, { ideLive, ideTrack }));
afterEach(() => soloed.clear()); // a failed solo test must not silence the rest

describe('live plugin', () => {
  it('turns control numbers into live slots and keeps other numbers', () => {
    const { output, liveSlots, miniLocations } = transpiler(SONG);
    expect(liveSlots.map((s) => [SONG.slice(s.from, s.to), s.control])).toEqual([
      ['.8', 'gain'],
      ['.5', 'gain'],
      ['-.25', 'pan'],
      ['600', 'cutoff'], // Strudel's name for lpf: the key the event's value carries
    ]);
    expect(output).toContain(`ideLive('live_${SONG.indexOf('.8)')}', 0.8)`);
    expect(output).toContain(`ideLive('live_${SONG.indexOf('-.25')}', -0.25)`);
    expect(output).toContain('fast(2)'); // fast is not a control
    expect(output).toContain('setcpm(120 / 4)');
    expect(output).toContain(`ideTrack('kick', s(`);
    expect(miniLocations.length).toBeGreaterThan(0);
  });

  it('a live value is heard on the next query without re-evaluating', async () => {
    const pattern = await evaluate(SONG);
    const kickGain = () => pattern.queryArc(0, 0.25).find((h) => h.value.s === 'bd').value.gain;
    expect(kickGain()).toBe(0.8);
    liveValues[meta.liveSlots[0].id] = 0.3;
    expect(kickGain()).toBe(0.3);
  });

  it('captures every track pattern, muted ones too, and solos at query time', async () => {
    const pattern = await evaluate(SONG);
    expect([...trackPatterns().keys()]).toEqual(['kick', 'hats', 'bass']);
    expect(trackPatterns().get('hats').queryArc(0, 1).length).toBe(8); // muted, still captured
    expect(pattern.queryArc(0, 1).filter((h) => h.value.s === 'hh')).toHaveLength(0); // but silent
    soloed.add('bass');
    expect(pattern.queryArc(0, 1).filter((h) => h.value.s === 'bd')).toHaveLength(0);
    expect(pattern.queryArc(0, 1).filter((h) => h.value.s === 'sawtooth').length).toBeGreaterThan(0);
    soloed.clear();
    expect(pattern.queryArc(0, 1).filter((h) => h.value.s === 'bd')).toHaveLength(4);
  });

  it('keeps the previous tracks when an evaluation fails', async () => {
    await evaluate(SONG);
    await evaluate('kick: s("bd").oops()');
    expect([...trackPatterns().keys()]).toEqual(['kick', 'hats', 'bass']);
  });

  // Strudel's repl.mjs: a label containing $ is anonymous, never a track.
  it('does not capture labels containing $ as tracks', async () => {
    await evaluate('$: s("bd")\nfoo$: s("hh")\nkick: s("sd")');
    expect([...trackPatterns().keys()]).toEqual(['kick']);
  });

  it('solo silences anonymous lines too', async () => {
    const pattern = await evaluate('$: s("hh*8")\nfoo$: s("cp")\nbass: s("bd*4")');
    const sounds = () => new Set(pattern.queryArc(0, 1).map((h) => h.value.s));
    expect([...sounds()].sort()).toEqual(['bd', 'cp', 'hh']);
    soloed.add('bass');
    expect([...sounds()]).toEqual(['bd']);
    soloed.clear();
    expect(sounds().size).toBe(3);
  });

  it('a failed evaluation leaves the playing pattern its own live values', async () => {
    const pattern = await evaluate('kick: s("bd*4").gain(.8)');
    const id = meta.liveSlots[0].id;
    const gain = () => pattern.queryArc(0, 0.25)[0].value.gain;
    await evaluate('kick: s("bd*4").gain(.2).oops()'); // same offset, different number, then fails
    expect(gain()).toBe(0.8);
    expect(liveValues[id]).toBe(0.8);
  });

  it('a panel write after a successful evaluation reaches the new pattern only', async () => {
    const old = await evaluate('kick: s("bd*4").gain(.8)');
    const next = await evaluate('kick: s("bd*4").gain(.6)');
    liveValues[meta.liveSlots[0].id] = 0.1;
    expect(next.queryArc(0, 0.25)[0].value.gain).toBe(0.1);
    expect(old.queryArc(0, 0.25)[0].value.gain).toBe(0.8);
  });

  it('names tracks like the song reader: underscores stripped, solo prefix kept', () => {
    expect(trackName('_hats')).toBe('hats');
    expect(trackName('hats_')).toBe('hats');
    expect(trackName('Sbass')).toBe('Sbass');
  });
});
