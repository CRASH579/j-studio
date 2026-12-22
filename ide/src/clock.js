// Strudel's own scheduler (core/cyclist.mjs, unmodified) with two changes made through its public options:
// 1. Its timer runs in a Web Worker. repl() takes `setInterval`/`clearInterval` (core/repl.mjs:30-31) and passes
//    them to the Cyclist (repl.mjs:74-75), which hands them to createClock (core/cyclist.mjs:149-150,
//    core/zyklus.mjs:10-11). Main-thread timers are clamped and coalesced by WebKit; worker messages are not.
//    The Cyclist fixes the clock's interval and overlap at 0.1 s (cyclist.mjs:147-148); the worker only decides
//    when a tick runs, every TICK_MS.
// 2. A longer lookahead. The Cyclist adds `latency` to every event (cyclist.mjs:107) but drops a whole tick
//    whose phase is already behind the clock time (cyclist.mjs:62-66), so after a main-thread stall events are
//    discarded even when `latency` would still cover them. The clock time handed to a tick therefore advances
//    at most MAX_STEP_S per tick: after a stall the missed phases are scheduled (and counted late if their time
//    has passed) instead of discarded. Stall tolerance = 0.2 s window + LATENCY_S - TICK_MS.
export const TICK_MS = 25;
export const LATENCY_S = 0.2; // recorded in playback_sessions
const MAX_STEP_S = 0.1; // below the Cyclist's 0.2 s window, so a tick never jumps past unscheduled phases
const RESYNC_S = 2; // after a longer gap (sleep), give up catching up: that music is gone

// Clock time for the Cyclist: real audio time, except inside a tick, where it may lag after a stall.
export function createClockTime(audioNow) {
  let tickTime = null;
  let last = null;
  return {
    get: () => tickTime ?? audioNow(),
    // Runs one clock tick with the slew-limited time.
    tick(onTick) {
      const now = audioNow();
      tickTime = last === null || now - last > RESYNC_S ? now : Math.min(now, last + MAX_STEP_S);
      last = tickTime;
      try {
        onTick();
      } finally {
        tickTime = null;
      }
    },
    // Called when the clock starts: zyklus runs its first tick directly at real time just before this, so that
    // time is the baseline the slew starts from (a stall right after Play is then caught up, not dropped).
    reset() {
      last = audioNow();
    },
  };
}

// setInterval/clearInterval for createClock, driven by a worker that posts a message every TICK_MS.
// `worker` is a Worker running tick-worker.js (or a test double with postMessage/onmessage).
export function createWorkerTimer(worker, clockTime) {
  let tickFn = null;
  let id = 0;
  worker.onmessage = () => tickFn && clockTime.tick(tickFn);
  return {
    setInterval(fn) {
      tickFn = fn;
      clockTime.reset();
      worker.postMessage(TICK_MS);
      return ++id;
    },
    clearInterval(which) {
      if (which !== id) return;
      tickFn = null;
      worker.postMessage(0);
    },
  };
}
