import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sounds: {},
  getSampleBuffer: vi.fn(async () => ({})),
  getFontBufferSource: vi.fn(async () => ({})),
  onTriggerSynth: vi.fn(async () => undefined),
}));
vi.mock('@strudel/webaudio', () => ({
  getAudioContext: () => ({}),
  getSound: (key) => mocks.sounds[key],
  getSampleBuffer: mocks.getSampleBuffer,
  onTriggerSynth: mocks.onTriggerSynth,
  // superdough's own: picks the url from a bank
  getSampleInfo: (value, bank) => ({ url: Array.isArray(bank) ? bank[value.n ?? 0] : Object.values(bank)[0][0] }),
}));
vi.mock('@strudel/soundfonts', () => ({ getFontBufferSource: mocks.getFontBufferSource }));

import { sequence } from '@strudel/core';
import { preloadSounds } from '../src/preload.js';

beforeEach(() => {
  mocks.getSampleBuffer.mockClear();
  mocks.getFontBufferSource.mockClear();
  mocks.onTriggerSynth.mockClear();
  mocks.sounds.bd = { data: { type: 'sample', samples: ['bd.wav'] } };
  mocks.sounds.gm_epiano1 = { data: { type: 'soundfont', fonts: ['epiano'] } };
  mocks.sounds.wt_flute = { data: { type: 'wavetable', tables: ['flute.wav'], frameLen: 256 } };
});

describe('preloadSounds', () => {
  it('counts only loads it starts: a second pass over the same range starts none', async () => {
    const song = sequence({ s: 'bd' }, { s: 'gm_epiano1', note: 'c4' }, { s: 'wt_flute' });
    const first = await preloadSounds(song, 0, 1, 0.5);
    expect(first).toMatchObject({ sounds: 3, fonts: 1, failed: [] });
    const second = await preloadSounds(song, 0, 1, 0.5);
    expect(second).toMatchObject({ sounds: 3, fonts: 0, failed: [] });
    expect(mocks.onTriggerSynth).toHaveBeenCalledTimes(1);
  });

  it('loads wavetables through superdough, once, under a preload label', async () => {
    mocks.sounds.wt_other = { data: { type: 'wavetable', tables: ['other.wav'] } };
    await preloadSounds(sequence({ s: 'wt_other' }), 0, 1, 0.5);
    const [t, value, , tables, , frameLen] = mocks.onTriggerSynth.mock.calls[0];
    expect(t).toBeGreaterThanOrEqual(0); // a negative time leaves the worklet running forever
    expect(value.s).toBe('preload wt_other');
    expect(tables).toEqual(['other.wav']);
    expect(frameLen).toBe(2048);
  });

  it('names every failed sound, wavetables included', async () => {
    mocks.sounds.snare = { data: { type: 'sample', samples: ['sn.wav'] } };
    mocks.sounds.wt_bad = { data: { type: 'wavetable', tables: ['bad.wav'] } };
    mocks.getSampleBuffer.mockRejectedValueOnce(new Error('404'));
    mocks.onTriggerSynth.mockRejectedValueOnce(new Error('no worklet'));
    const r = await preloadSounds(sequence({ s: 'snare' }, { s: 'wt_bad' }, { s: 'bd', n: 0 }), 0, 1, 0.5);
    expect(r.failed.sort()).toEqual(['snare', 'wt_bad']);
  });

  it('rejects with the error of a pattern that throws when queried', async () => {
    const broken = sequence({ s: 'bd' }).withValue((v) => v.nope.x);
    await expect(preloadSounds(broken, 0, 1, 0.5)).rejects.toThrow(/undefined/);
  });
});
