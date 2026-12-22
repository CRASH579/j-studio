import { Cyclist, pure } from '@strudel/core';
import { describe, expect, it } from 'vitest';
import { LATENCY_S, createClockTime, createWorkerTimer } from '../src/clock.js';

const SECONDS = 4; // of pure('x').fast(16) at Strudel's default 0.5 cycles per second: 8 events a second

// Plays SECONDS of fake audio time with the main thread blocked for `stallMs` from 1.5 s. Returns how many
// events were handed to the output for that span (`due`) and how many of them after their time (`late`).
async function play({ ours, stallMs, stallFrom = 1500 }) {
  let audio = 0;
  let periodMs;
  let fire;
  const scheduled = [];
  const options = { getTime: () => audio, onSchedule: (hap, t) => scheduled.push({ t, at: audio }) };
  if (ours) {
    const clockTime = createClockTime(() => audio);
    const worker = { postMessage: (ms) => ms && (periodMs = ms) };
    const timer = createWorkerTimer(worker, clockTime);
    Object.assign(options, { getTime: clockTime.get, setInterval: timer.setInterval, clearInterval: timer.clearInterval });
    fire = () => worker.onmessage();
  } else {
    options.setInterval = (fn, ms) => ((fire = fn), (periodMs = ms), 1);
    options.clearInterval = () => {};
  }
  const cyclist = new Cyclist(options);
  if (ours) cyclist.latency = LATENCY_S;
  await cyclist.setPattern(pure('x').fast(16));
  await cyclist.start();
  let queued = 0;
  for (let ms = 1; ms < SECONDS * 1000; ms++) {
    audio = ms / 1000;
    if (ms % periodMs === 0) queued++; // the timer fired; its callback waits while the main thread is busy
    const stalled = ms >= stallFrom && ms < stallFrom + stallMs;
    for (; !stalled && queued > 0; queued--) fire();
  }
  cyclist.stop();
  return { due: scheduled.filter((s) => s.t < SECONDS).length, late: scheduled.filter((s) => s.t < s.at).length };
}

// Events lost to a stall: those the same clock delivers without one, minus those it delivered.
async function stall(ours, stallMs, stallFrom) {
  const clean = await play({ ours, stallMs: 0 });
  const r = await play({ ours, stallMs, stallFrom });
  return { late: r.late, missing: clean.due - r.due, clean };
}

describe('Strudel Cyclist clock under a main-thread stall', () => {
  it('without a stall, as shipped and ours deliver the same events on time', async () => {
    const shipped = await play({ ours: false, stallMs: 0 });
    const ours = await play({ ours: true, stallMs: 0 });
    expect(shipped.late + ours.late).toBe(0);
    expect(ours.due).toBeGreaterThanOrEqual(30); // ~8 a second, minus the start-up latency
    expect(Math.abs(ours.due - shipped.due)).toBeLessThanOrEqual(1); // ours starts 0.1 s later (latency)
  });

  it('as shipped (100 ms main-thread timer, 0.1 s latency), a 300 ms stall drops events silently', async () => {
    const r = await stall(false, 300);
    expect(r.missing).toBeGreaterThan(0);
    expect(r.late).toBe(0);
  });

  it('with the worker timer and the longer lookahead, a 300 ms stall loses nothing', async () => {
    expect(await stall(true, 300)).toMatchObject({ late: 0, missing: 0 });
  });

  it('a stall beyond the tolerance shows up as late events the meter counts, not silent gaps', async () => {
    const r = await stall(true, 600);
    expect(r.late).toBeGreaterThan(0);
    expect(r.missing).toBe(0);
  });

  it('a stall right after Play is caught up too (the first tick runs directly, before the worker timer)', async () => {
    expect(await stall(true, 300, 1)).toMatchObject({ late: 0, missing: 0 });
    expect(await stall(true, 350, 1)).toMatchObject({ late: 0, missing: 0 });
  });

  // A Cyclist on ours with a fake audio clock and a worker double that records what it is told.
  function rig() {
    let audio = 0;
    const scheduled = [];
    const sent = [];
    const clockTime = createClockTime(() => audio);
    const worker = { postMessage: (ms) => sent.push(ms) };
    const timer = createWorkerTimer(worker, clockTime);
    const cyclist = new Cyclist({
      getTime: clockTime.get,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
      onSchedule: (hap, t) => scheduled.push({ t, at: audio }),
    });
    cyclist.latency = LATENCY_S;
    const run = (toS) => {
      for (; audio < toS; ) {
        audio = Math.round((audio + 0.025) * 1000) / 1000;
        worker.onmessage();
      }
    };
    return { cyclist, scheduled, sent, run, setAudio: (t) => (audio = t) };
  }

  it('Stop stops the worker timer and nothing is scheduled after it', async () => {
    const { cyclist, scheduled, sent, run } = rig();
    await cyclist.setPattern(pure('x').fast(16));
    await cyclist.start();
    run(1);
    cyclist.stop();
    const n = scheduled.length;
    expect(n).toBeGreaterThan(0);
    expect(sent.at(-1)).toBe(0);
    run(2); // stale worker messages still in flight
    expect(scheduled.length).toBe(n);
  });

  it('Play after a 1.9 s stop starts from the present: nothing is late', async () => {
    const { cyclist, scheduled, run, setAudio } = rig();
    await cyclist.setPattern(pure('x').fast(16));
    await cyclist.start();
    run(1);
    cyclist.stop();
    setAudio(2.9);
    const before = scheduled.length;
    await cyclist.start();
    run(3.9);
    const after = scheduled.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((s) => s.t < s.at)).toEqual([]);
  });
});
