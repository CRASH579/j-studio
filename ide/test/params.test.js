import { describe, expect, it } from 'vitest';
import { parseSong } from '../src/model.js';
import { addable, fromN, knobsOf, param, startValue, statedRange, toN } from '../src/params.js';

describe('param', () => {
  it('uses the mock ranges by any name of the control', () => {
    expect(param('lpf')).toMatchObject({ label: 'Cutoff', min: 40, max: 16000, log: true, group: 'Filter' });
    expect(param('cutoff').label).toBe('Cutoff');
    expect(param('attack')).toMatchObject({ max: 4, curve: 2, group: 'Envelope' });
    expect(param('distort').group).toBe('Drive');
    expect(param('room').group).toBe('Space');
    expect(param('pan').group).toBe('Source');
  });

  it('reads a stated range from the reference otherwise', () => {
    expect(statedRange('<p>between 0 and 1</p>')).toEqual([0, 1]);
    expect(statedRange('<p>most useful values are between 0 and 4000</p>')).toEqual([0, 4000]);
    expect(statedRange('<p>between 0 and <em>n</em></p>')).toBeNull();
    expect(param('crush')).toMatchObject({ min: 1, max: 16 }); // "between 1 (...) to 16"
  });

  it('maps knob positions both ways', () => {
    const lpf = param('lpf');
    expect(fromN(toN(600, lpf), lpf)).toBeCloseTo(600, 6);
    const attack = param('attack');
    expect(fromN(toN(1, attack), attack)).toBeCloseTo(1, 6);
    expect(toN(99999, lpf)).toBe(1);
  });
});

describe('knobs of a track', () => {
  it('only for settings on the line, last call wins, gain and the sound are not knobs', () => {
    const [bass] = parseSong('bass: note("c2").s("sawtooth").lpf(600).lpf(800).room(sine).gain(.8)').tracks;
    expect(knobsOf(bass).map((k) => [k.name, k.value, k.group])).toEqual([
      ['lpf', 800, 'Filter'],
      ['room', null, 'Space'],
    ]);
  });

  it('widens a knob to include the value in the code', () => {
    const [pad] = parseSong('pad: note("c3").lpf(20000)').tracks;
    expect(knobsOf(pad)[0]).toMatchObject({ value: 20000, max: 20000 });
  });

  it('starts an added setting where it does not silence the track', () => {
    expect(startValue('delay')).toBe(0); // superdough's own default
    expect(startValue('lpf')).toBe(16000); // the mock's default: open
    expect(startValue('bpf')).toBe(1000); // Strudel's own example, not a silent bpf(0)
    expect(startValue('crush')).toBe(16); // no crushing, not crush(1)
    expect(startValue('coarse')).toBe(1); // no effect, not coarse(0)
    expect(param('bpf')).toMatchObject({ max: 8000, log: true }); // the range of those examples
    for (const name of ['bpf', 'coarse', 'crush', 'clip', 'end', 'legato', 'velocity']) {
      const p = param(name);
      expect(startValue(name), name).toBeGreaterThan(p.min);
    }
    expect(startValue('velocity')).toBe(1);
  });

  it('the + offers numeric superdough settings not already on the line', () => {
    const [bass] = parseSong('bass: note("c2").s("sawtooth").lpf(600)').tracks;
    const names = addable(bass).map((a) => a.name);
    expect(names).toContain('room');
    expect(names).toContain('crush');
    expect(names).not.toContain('lpf');
    expect(names).not.toContain('gain');
    expect(names).not.toContain('s');
    expect(addable(bass)[0].group).toBe('Source');
  });
});
