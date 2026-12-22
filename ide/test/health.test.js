import { describe, expect, it } from 'vitest';
import { createHealthMeter, formatHealth, healthDetail, playbackError, soundRequests } from '../src/health.js';

const hap = (value, onset = true) => ({ value, hasOnset: () => onset });
const sounds = {
  roland_bd: { data: { type: 'sample', samples: ['bd.wav'] } },
  piano: { data: { type: 'sample', samples: { c4: ['c4.mp3'] } } },
  gm_epiano1: { data: { type: 'soundfont', fonts: ['epiano'] } },
  sawtooth: { data: { type: 'synth' } },
  wt_flute: { data: { type: 'wavetable', tables: ['flute.wav'] } },
};
const lookup = (key) => sounds[key.toLowerCase()];
const START = { nowMs: 0, iso: '2026-11-13T10:00:00.000Z', latencyMs: 200, tickMs: 25, preload: { bars: 32, sounds: 5, failed: 1, ms: 300 } };

describe('soundRequests', () => {
  it('keeps one request per distinct sample or soundfont load', () => {
    const haps = [
      hap({ s: 'bd', bank: 'Roland' }),
      hap({ s: 'bd', bank: 'Roland' }),
      hap({ s: 'piano', note: 'c4' }),
      hap({ s: 'piano', note: 'e4' }),
      hap({ s: 'gm_epiano1', note: 'c4' }),
    ];
    expect(soundRequests(haps, lookup).map((r) => [r.key, r.type, r.value.note])).toEqual([
      ['Roland_bd', 'sample', undefined],
      ['piano', 'sample', 'c4'],
      ['piano', 'sample', 'e4'],
      ['gm_epiano1', 'soundfont', 'c4'],
    ]);
  });

  it('keeps wavetables', () => {
    expect(soundRequests([hap({ s: 'wt_flute', n: 1 })], lookup).map((r) => [r.key, r.type])).toEqual([['wt_flute', 'wavetable']]);
  });

  it('separates sample indexes and skips synths, unknown sounds and haps without onset', () => {
    expect(soundRequests([hap({ s: 'bd', bank: 'Roland', n: 0 }), hap({ s: 'bd', bank: 'Roland', n: 1 })], lookup)).toHaveLength(2);
    const skipped = [hap({ s: 'sawtooth' }), hap({ s: 'nosuch' }), hap({ s: 'bd', bank: 'Roland' }, false), hap('c3'), hap({ note: 'c3' })];
    expect(soundRequests(skipped, lookup)).toEqual([]);
  });
});

describe('createHealthMeter', () => {
  it('measures one play', () => {
    const meter = createHealthMeter(100);
    meter.start(START);
    meter.scheduled(10.2, 10.0); // on time
    meter.scheduled(9.98, 10.0); // 20 ms late
    meter.scheduled(9.95, 10.0); // 50 ms late
    meter.logged({ message: '[sampler] loading sound "piano:0" took too long', type: 'highlight' });
    meter.logged({ message: '[webaudio] skip hap: still loading', type: undefined });
    meter.logged({ message: '[sampler] load sound "piano:0"..', type: 'load-sample' });
    meter.logged({ message: '[sampler] load sound "piano:0"... done! loaded 5 KiB in 20ms', type: 'loaded-sample' });
    meter.loads(2); // soundfont loads of a background preload
    meter.tick(100);
    meter.tick(450); // 250 ms late
    meter.frame(16.7);
    meter.frame(40);
    meter.edit({ docMs: 2, applyMs: 3, heardMs: 30 });
    meter.edit({ docMs: 4, applyMs: 12, heardMs: 20 });
    meter.key(9);
    meter.key(14);
    const session = meter.stop('2026-11-13T10:02:00.000Z');
    expect(session.maxLateMs).toBeCloseTo(50, 6);
    expect(session).toEqual({
      startedAt: '2026-11-13T10:00:00.000Z',
      endedAt: '2026-11-13T10:02:00.000Z',
      latencyMs: 200,
      tickMs: 25,
      preloadBars: 32,
      preloadSounds: 5,
      preloadFailed: 1,
      preloadMs: 300,
      lateEvents: 2,
      maxLateMs: session.maxLateMs,
      loadDrops: 1,
      lateDrops: 1,
      lateLoads: 3,
      maxMainThreadGapMs: 250,
      frames: 2,
      slowFrames: 1,
      panelEdits: 2,
      maxEditDocMs: 4,
      maxEditApplyMs: 12,
      maxEditHeardMs: 30,
      keyNotes: 2,
      maxKeyLatencyMs: 14,
    });
  });

  it('ignores everything outside a play', () => {
    const meter = createHealthMeter();
    meter.scheduled(0, 1);
    meter.logged({ message: 'took too long' });
    meter.edit({ docMs: 1, applyMs: 1, heardMs: 1 });
    meter.key(1);
    expect(meter.stop('x')).toBeUndefined();
  });

  it('counts wavetable drops and loads, but not the preload own still-loading log', () => {
    const meter = createHealthMeter();
    meter.start(START);
    meter.logged({ message: '[wavetable] still loading sound "wt_flute:0"', type: 'highlight' });
    meter.logged({ message: '[wavetable] still loading sound "preload wt_flute:0"', type: 'highlight' });
    meter.logged({ message: '[wavetable] load table wt_flute:0..', type: 'load-table' });
    meter.logged({ message: '[wavetable] load table wt_flute:0... done! loaded 5 KiB in 20ms', type: 'loaded-table' });
    expect(meter.snapshot()).toMatchObject({ lateDrops: 1, lateLoads: 1, loadDrops: 0 });
  });

  it('keeps NaN and Infinity out of every number', () => {
    const meter = createHealthMeter(100);
    meter.start(START);
    meter.scheduled(NaN, 1);
    meter.scheduled(0, NaN);
    meter.tick(NaN);
    meter.tick(500);
    meter.edit({ docMs: NaN, applyMs: 1, heardMs: NaN });
    meter.key(NaN);
    meter.scheduled(0.9, 1);
    const session = meter.stop('x');
    expect(JSON.parse(JSON.stringify(session))).toEqual(session);
    expect(session).toMatchObject({ lateEvents: 1, maxMainThreadGapMs: 400, maxEditDocMs: 0, maxEditApplyMs: 1, maxKeyLatencyMs: 0 });
  });

  it('keeps non-numbers from loads() and start()', () => {
    const meter = createHealthMeter();
    meter.start({ nowMs: NaN, iso: 'x', latencyMs: undefined, tickMs: NaN, preload: { bars: 32, sounds: undefined, failed: NaN, ms: Infinity } });
    meter.loads(undefined);
    meter.loads(NaN);
    meter.loads(2);
    const session = meter.stop('y');
    expect(session).toMatchObject({ lateLoads: 2, latencyMs: 0, tickMs: 0, preloadBars: 32, preloadSounds: 0, preloadFailed: 0, preloadMs: 0 });
    expect(JSON.parse(JSON.stringify(session))).toEqual(session);
  });

  it('formats the readout like the mock', () => {
    const meter = createHealthMeter();
    meter.start(START);
    meter.scheduled(0, 1);
    meter.logged({ message: '[webaudio] skip hap: still loading' });
    expect(formatHealth(meter.snapshot())).toBe('late 1 · drop 1');
    expect(healthDetail(meter.snapshot())).toBe(
      'max late 1000 ms · load drops 0 · late drops 1 · loads after start 0 · stall 0 ms · slow frames 0/0 · lookahead 200 ms',
    );
  });
});

describe('playbackError', () => {
  it('picks the errors Strudel only logs while a song plays', () => {
    expect(playbackError({ message: '[getSchedule] error: sound bdd not found! Is it loaded?' })).toMatch(/bdd not found/);
    expect(playbackError({ message: '[cyclist] error: x is not a function' })).toMatch(/x is not a function/);
    expect(playbackError({ message: '[query] error: v.nope is undefined' })).toMatch(/nope/);
    expect(playbackError({ message: '[superdough] error: bad modulator' })).toMatch(/modulator/);
    expect(playbackError({ message: '[sampler] could not load "bd:9"' })).toMatch(/could not load/);
    expect(playbackError({ message: '[sampler] load sound "bd:0"..' })).toBeNull();
    expect(playbackError({ message: '[cyclist] start' })).toBeNull();
  });
});
