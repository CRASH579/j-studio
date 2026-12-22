import { describe, expect, it } from 'vitest';
import { Applied } from '../src/applied.js';
import { createEvalLoop } from '../src/evalloop.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

// A loop on a real Applied with a fake repl. `evaluate`/`silence` may be overridden per test.
function rig({ evaluate, silence, say = () => {}, evaluated = () => {}, code = 'a: s("bd")' } = {}) {
  const r = { applied: new Applied(code), said: [], ran: [], installed: [], silenced: [] };
  r.applied.checkpoint();
  r.applied.evaluating();
  r.applied.evaluated(code, []);
  r.loop = createEvalLoop({
    applied: () => r.applied,
    evaluate: async (c) => {
      r.ran.push(c);
      if (evaluate) return evaluate(c, r);
      r.applied.evaluated(c, []); // the repl's afterEval
      return {};
    },
    silence: async (c) => {
      r.silenced.push(c);
      if (silence) return silence(c, r);
      r.applied.evaluated(c, []);
      return {};
    },
    error: () => 'boom',
    say: (m) => {
      r.said.push(m);
      say(m);
    },
    installed: (s) => r.installed.push(s),
    evaluated,
  });
  r.go = (c) => r.loop.request(r.applied.applyAll(c)); // as the engine does: the typed code becomes the playing code
  return r;
}

describe('the evaluation loop', () => {
  it('empty or blank code is silence, never an evaluation', async () => {
    const r = rig();
    await r.go('').done;
    await r.go('  \n').done;
    expect(r.ran).toEqual([]);
    expect(r.silenced).toEqual(['', '  \n']);
  });

  it('an evaluation that throws is reported and the next request still runs', async () => {
    let n = 0;
    const r = rig({
      evaluate: (c, rig) => {
        if (n++ === 0) throw new Error('no code to evaluate');
        rig.applied.evaluated(c, []);
        return {};
      },
    });
    await r.go('x').done;
    expect(r.said).toEqual(['no code to evaluate']);
    await r.go('y').done; // a jammed loop never runs this
    expect(r.ran).toEqual(['x', 'y']);
  });

  it('a callback that throws does not jam the loop', async () => {
    let boom = true;
    const r = rig({
      evaluated: () => {
        if (boom) {
          boom = false;
          throw new Error('onEvaluated failed');
        }
      },
    });
    await r.go('x').done;
    expect(r.said).toContain('onEvaluated failed');
    await r.go('y').done;
    expect(r.ran).toEqual(['x', 'y']);
  });

  it('a status line that throws does not jam the loop', async () => {
    const r = rig({
      say: () => {
        throw new Error('no status line');
      },
    });
    await r.go('x').done;
    await r.go('y').done;
    expect(r.ran).toEqual(['x', 'y']);
  });

  it('after a load, the previous song’s evaluation is dropped: no installed, no evaluated, no fall-back', async () => {
    let release;
    const gate = new Promise((res) => (release = res));
    const evaluated = [];
    const r = rig({
      evaluated: (p) => evaluated.push(p),
      evaluate: async (c) => {
        if (c === 'old') await gate; // I/O, e.g. a bare samples()
        return null; // and it fails: Applied.failed must not run on the new song's Applied either
      },
    });
    const old = r.go('old');
    await tick();
    // ⌘O: a new song
    r.loop.reset();
    r.applied = new Applied('new');
    r.applied.checkpoint();
    const fresh = r.loop.request('new');
    release();
    await old.done;
    await fresh.done;
    expect(r.said).toEqual(['boom']); // only the new song's own failure; nothing from 'old'
    expect(r.ran).toEqual(['old', 'new']);
    expect(r.installed).toEqual([]);
    expect(evaluated).toEqual([]);
  });

  it('queued code of the previous song is not run after a load', async () => {
    let release;
    const gate = new Promise((res) => (release = res));
    const r = rig({
      evaluate: async (c, rig) => {
        if (c === 'old1') await gate;
        rig.applied.evaluated(c, []);
        return {};
      },
    });
    r.go('old1');
    await tick();
    r.go('old2'); // queued behind old1
    r.loop.reset();
    r.applied = new Applied('new');
    release();
    await r.loop.request('new').done;
    expect(r.ran).not.toContain('old2');
  });

  it('inFlight is the code being evaluated, and null once a song was loaded', async () => {
    let release;
    const gate = new Promise((res) => (release = res));
    const r = rig({ evaluate: async () => (await gate, null) });
    const run = r.go('x');
    await tick();
    expect(r.loop.inFlight).toBe('x');
    r.loop.reset();
    expect(r.loop.inFlight).toBeNull();
    release();
    await run.done;
  });
});
