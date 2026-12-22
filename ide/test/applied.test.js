import { ChangeSet, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { Applied } from '../src/applied.js';

const CODE = 'kick: s("bd*4").gain(.8)\nbass: note("c2 eb2").lpf(600)';
const at = (code, text, n = 0) => {
  let i = -1;
  for (let k = 0; k <= n; k++) i = code.indexOf(text, i + 1);
  return i;
};

// A tiny editor: a CodeMirror state plus the tracker, as the app wires them.
function editor(code = CODE) {
  let state = EditorState.create({ doc: code });
  const applied = new Applied(code);
  const edit = (spec) => {
    const tr = state.update({ changes: spec });
    state = tr.state;
    return tr;
  };
  return {
    applied,
    get doc() {
      return state.doc.toString();
    },
    type(spec) {
      applied.typed(edit(spec).changes);
    },
    panel(spec, opts) {
      const tr = edit(spec);
      return applied.panel(tr.changes, state.doc.toString(), opts);
    },
  };
}

describe('Applied', () => {
  it('typed edits wait, panel edits apply on top of the playing code', () => {
    const e = editor();
    e.type({ from: at(CODE, 'eb2'), to: at(CODE, 'eb2') + 3, insert: 'g1' }); // typed, not applied
    const gain = at(e.doc, '.8');
    const { code, live } = e.panel({ from: gain, to: gain + 2, insert: '.5' });
    expect(e.doc).toBe('kick: s("bd*4").gain(.5)\nbass: note("c2 g1").lpf(600)');
    expect(code).toBe('kick: s("bd*4").gain(.5)\nbass: note("c2 eb2").lpf(600)'); // the typing is not applied
    expect(live).toBeNull(); // no evaluation yet, so no live numbers
    expect(e.applied.dirty).toBe(true);
  });

  it('a value edit on a live number is live, with no evaluation', () => {
    const e = editor();
    const slot = { id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' };
    e.applied.checkpoint();
    e.applied.evaluating();
    e.applied.evaluated(CODE, [slot]);
    e.type({ from: 0, to: 0, insert: '// hi\n' }); // typing above shifts the editor positions
    const gain = at(e.doc, '.8');
    const r1 = e.panel({ from: gain, to: gain + 2, insert: '.35' });
    expect(r1.live).toEqual([{ id: 'live_19', value: 0.35, control: 'gain' }]);
    const r2 = e.panel({ from: gain, to: gain + 3, insert: '1' }); // the slot followed the first edit
    expect(r2.live).toEqual([{ id: 'live_19', value: 1, control: 'gain' }]);
    expect(r2.code).toBe(CODE.replace('.8', '1'));
  });

  it('structural edits are not live', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.evaluated(CODE, [{ id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' }]);
    expect(e.panel({ from: 0, to: 0, insert: '_' }).live).toBeNull(); // mute
    expect(e.panel({ from: at(e.doc, '.8'), to: at(e.doc, '.8') + 2, insert: 'sine' }).live).toBeNull();
  });

  it('an edit inside unapplied typing applies the whole editor document', () => {
    const e = editor();
    const end = CODE.length;
    e.type({ from: end, to: end, insert: '.gain(.4)' });
    const g = at(e.doc, '.4');
    const { code } = e.panel({ from: g, to: g + 2, insert: '.6' });
    expect(code).toBe(e.doc);
    expect(e.applied.dirty).toBe(false);
  });

  it('a failed Ctrl+Enter keeps the previous code as playing, typing kept as pending', () => {
    const e = editor();
    e.type({ from: CODE.length, to: CODE.length, insert: '.oops(' });
    const tried = e.applied.applyAll(e.doc);
    e.type({ from: 0, to: 0, insert: ' ' }); // typing while it evaluates
    e.applied.failed(tried);
    expect(e.applied.code).toBe(CODE);
    expect(e.applied.pending.apply(e.applied.playing).toString()).toBe(e.doc);
  });

  it('live numbers of an older evaluation follow the edits made since', () => {
    const e = editor();
    e.applied.checkpoint(); // CODE is about to be evaluated
    e.panel({ from: 0, to: 0, insert: '_' }); // a mute while it evaluates
    e.applied.evaluated(CODE, [{ id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' }]);
    expect(e.applied.slots).toEqual([{ id: 'live_19', from: at(CODE, '.8') + 1, to: at(CODE, '.8') + 3, control: 'gain' }]);
  });

  it('maps positions of the evaluated code to the editor after typing', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.evaluated(CODE, []);
    e.type({ from: 0, to: 0, insert: '// x\n' });
    expect(e.applied.toEditor(at(CODE, 'bd'))).toBe(at(e.doc, 'bd'));
  });

  it('maps them after live-number edits too, which change the code but not the evaluated pattern', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.evaluated(CODE, [{ id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' }]);
    const gain = at(e.doc, '.8');
    expect(e.panel({ from: gain, to: gain + 2, insert: '.55' }).live).not.toBeNull(); // no evaluation
    e.type({ from: 0, to: 0, insert: '// x\n' });
    expect(e.applied.toEditor(at(CODE, 'c2'))).toBe(at(e.doc, 'c2')); // c2 sits after the longer number
  });

  // The overlap path: a drag on text that was typed but not applied applies the whole editor text.
  describe('overlap with unapplied typing', () => {
    const overlap = () => {
      const e = editor();
      e.applied.checkpoint();
      e.applied.evaluated(CODE, []);
      e.type({ from: CODE.length, to: CODE.length, insert: '.gain(.4)' });
      const g = at(e.doc, '.4');
      const r = e.panel({ from: g, to: g + 2, insert: '.41' });
      return { e, r };
    };
    const consistent = (e) => {
      const a = e.applied;
      expect(a.sinceEval.newLength).toBe(a.playing.length);
      expect(a.pending.length).toBe(a.playing.length);
      expect(a.pending.newLength).toBe(e.doc.length);
    };

    it('keeps the change maps the length of the playing code, so the next drag step works', () => {
      const { e, r } = overlap();
      expect(r.code).toBe(e.doc);
      consistent(e);
      const g = at(e.doc, '.41');
      const r2 = e.panel({ from: g, to: g + 3, insert: '.42' }); // second step of the same drag
      expect(r2.code).toBe(e.doc);
      consistent(e);
      expect(e.applied.toEditor(at(CODE, 'bd'))).toBe(at(e.doc, 'bd'));
    });

    it('survives typing while it evaluates, and a failure afterwards', () => {
      const { e, r } = overlap();
      e.applied.checkpoint();
      e.type({ from: 0, to: 0, insert: ' ' }); // typing during the evaluation
      consistent(e);
      e.applied.failed(r.code);
      expect(e.applied.code).toBe(CODE);
      e.type({ from: 0, to: 0, insert: '!' }); // every later keystroke
      expect(e.applied.pending.apply(e.applied.playing).toString()).toBe(e.doc);
      expect(e.applied.toEditor(at(CODE, 'bd'))).toBe(at(e.doc, 'bd'));
    });
  });

  it('an older evaluation finishing keeps the Ctrl+Enter restore point', () => {
    const e = editor();
    const slot = { id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' };
    e.applied.checkpoint();
    e.applied.evaluated(CODE, [slot]);
    const q = e.panel({ from: 0, to: 0, insert: '_' }).code; // a mute: evaluation Q starts
    e.applied.checkpoint();
    e.type({ from: e.doc.length, to: e.doc.length, insert: '.oops(' });
    const t = e.applied.applyAll(e.doc); // Ctrl+Enter: evaluation T starts
    e.applied.checkpoint();
    e.applied.evaluated(q, [{ ...slot, from: slot.from + 1, to: slot.to + 1 }]); // Q finishes first
    e.applied.failed(t); // then T fails
    expect(e.applied.code).toBe(q);
    expect(e.applied.dirty).toBe(true);
    expect(e.applied.pending.apply(e.applied.playing).toString()).toBe(e.doc);
    expect(e.applied.slots).toEqual([{ ...slot, from: slot.from + 1, to: slot.to + 1 }]); // the first drag stays live
  });

  it('a panel edit during a Ctrl+Enter evaluation stays in the restore point', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.evaluated(CODE, []);
    e.type({ from: CODE.length, to: CODE.length, insert: '.oops(' });
    const t = e.applied.applyAll(e.doc);
    e.applied.checkpoint();
    e.panel({ from: 0, to: 0, insert: '_' }); // a drag/mute while T evaluates
    e.applied.failed(t);
    expect(e.applied.code).toBe('_' + CODE); // the mute applies to the fall-back code too
    expect(e.applied.pending.apply(e.applied.playing).toString()).toBe(e.doc);
  });

  it('a failed Ctrl+Enter gives the live numbers back', () => {
    const e = editor();
    const slot = { id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' };
    e.applied.checkpoint();
    e.applied.evaluated(CODE, [slot]);
    e.type({ from: CODE.length, to: CODE.length, insert: '.oops(' });
    const t = e.applied.applyAll(e.doc);
    expect(e.applied.slots).toEqual([]);
    e.applied.failed(t);
    expect(e.applied.slots).toEqual([slot]);
  });

  it('a heard edit (tempo) while a Ctrl+Enter runs needs no evaluation after it fails', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.evaluated(CODE, []);
    e.type({ from: CODE.length, to: CODE.length, insert: '.oops(' });
    const t = e.applied.applyAll(e.doc);
    e.applied.checkpoint();
    const i = at(e.doc, '600');
    expect(e.panel({ from: i, to: i + 3, insert: '700' }, { heard: true }).live).toEqual([]);
    expect(e.applied.failed(t)).toBeNull(); // the caller made it heard: nothing to evaluate
    expect(e.applied.code).toBe(CODE.replace('600', '700'));
    expect(e.applied.pending.apply(e.applied.playing).toString()).toBe(e.doc);
  });

  it('reads CRLF code with the same length as the editor', () => {
    const crlf = 'a: s("bd")\r\nb: s("hh")';
    const e = editor(crlf);
    expect(e.applied.playing.length).toBe(e.doc.length);
    e.type({ from: 0, to: 0, insert: '// x\n' }); // would throw on a length mismatch
    expect(e.applied.dirty).toBe(true);
  });

  it('refuses an evaluation that was never checkpointed', () => {
    const e = editor();
    expect(() => e.applied.evaluated(CODE, [])).toThrow(/never checkpointed/);
  });

  // Evaluations run one at a time, newest request last: Q can finish while T (a Ctrl+Enter) waits.
  describe('a drag while a newer evaluation waits', () => {
    const slot = { id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' };
    const setup = () => {
      const e = editor();
      e.applied.checkpoint();
      e.applied.evaluated(CODE, [slot]);
      const q = e.panel({ from: 0, to: 0, insert: '_' }).code; // mute: Q requested
      e.applied.checkpoint();
      e.type({ from: e.doc.length, to: e.doc.length, insert: '.oops(' });
      const t = e.applied.applyAll(e.doc); // Ctrl+Enter: T requested, waiting
      e.applied.checkpoint();
      e.applied.evaluated(q, [{ ...slot, from: slot.from + 1, to: slot.to + 1 }]); // Q finishes, T still waits
      const g = at(e.doc, '.8');
      const drag = e.panel({ from: g, to: g + 2, insert: '.3' });
      return { e, q, t, drag };
    };

    it('is not live (it would be lost or misplaced), so it is evaluated with the newest code', () => {
      const { e, drag } = setup();
      expect(e.applied.slots).toEqual([]);
      expect(drag.live).toBeNull();
      expect(drag.code).toContain('.gain(.3)');
    });

    it('then T fails: the playing code keeps the drag, and the next drag is heard', () => {
      const { e, t } = setup();
      e.applied.failed(t);
      expect(e.applied.code).toBe('_' + CODE.replace('.8', '.3')); // the playing code has the drag
      expect(e.applied.pending.apply(e.applied.playing).toString()).toBe(e.doc);
      expect(e.applied.dirty).toBe(true); // the broken typing still waits
      const g = at(e.doc, '.3');
      const next = e.panel({ from: g, to: g + 2, insert: '.6' });
      expect(next.code).toBe('_' + CODE.replace('.8', '.6')); // not the broken editor text
    });

    it('then T succeeds: the drag is in the code that plays next, and live again after it', () => {
      const { e, t, drag } = setup();
      e.applied.checkpoint(); // the engine queued drag.code right after the drag
      e.applied.evaluated(t, [{ ...slot, from: slot.from + 1, to: slot.to + 1 }]);
      expect(e.applied.slots).toEqual([]); // the drag's own evaluation is still queued
      e.applied.evaluated(drag.code, [{ ...slot, from: slot.from + 1, to: slot.to + 1 }]);
      const g = at(e.doc, '.3');
      expect(e.panel({ from: g, to: g + 2, insert: '.7' }).live).toEqual([{ id: 'live_19', value: 0.7, control: 'gain' }]);
    });
  });

  it('a code requested twice finishes twice without a false never-checkpointed error', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.checkpoint(); // Ctrl+Enter again, nothing typed
    e.applied.evaluated(CODE, []);
    expect(() => e.applied.evaluated(CODE, [])).not.toThrow();
    expect(() => e.applied.evaluated(CODE, [])).toThrow(/never checkpointed/);
  });

  // The refused double request: checkpointed twice, evaluated twice (no engine would, but the contract holds).
  it('a code never evaluated after being superseded does not hide the live numbers (I4)', () => {
    const e = editor();
    e.applied.checkpoint();
    e.applied.evaluated(CODE, []);
    e.applied.checkpoint();
    e.applied.checkpoint(); // the same code requested twice, one evaluation
    e.applied.evaluating();
    e.applied.evaluated(CODE, [{ id: 'live_19', from: at(CODE, '.8'), to: at(CODE, '.8') + 2, control: 'gain' }]);
    const g = at(e.doc, '.8');
    expect(e.panel({ from: g, to: g + 2, insert: '.5' }).live).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------
// The engine loop of plan Task 11, copied 1:1: a checkpoint per request, newest wins, evaluating() right before
// each evaluation, failed()/evaluated() after it, and the retry code failed() returns. `repl.evaluate` is fake but
// behaves like strudel/packages/core/repl.mjs:287-305: code containing `.oops(` fails; otherwise setPattern installs
// the pattern BEFORE afterEval calls applied.evaluated, and a throw from it is caught and reported as a failed
// evaluation while the new pattern plays. The test finishes each evaluation (`finish`) so requests can arrive meanwhile.
// ---------------------------------------------------------------------------------------------------
const flush = () => new Promise((r) => setTimeout(r, 0));
const BAD = '.oops(';

function rig(code = CODE) {
  let state = EditorState.create({ doc: code });
  const applied = new Applied(code);
  const edit = (spec) => {
    const tr = state.update({ changes: spec });
    state = tr.state;
    return tr;
  };
  const gainRange = (c) => {
    const i = c.indexOf('.gain(') + 6;
    return [i, c.indexOf(')', i)];
  };
  const slotsFor = (c) => (c.includes('.gain(') ? [{ id: 'g', from: gainRange(c)[0], to: gainRange(c)[1], control: 'gain' }] : []);
  const gainOf = (c) => (c.includes('.gain(') ? c.slice(...gainRange(c)) : null);
  const gates = [];
  const r = {
    applied,
    heard: { code, gain: gainOf(code) },
    starts: [],
    thrown: [], // what applied.evaluated threw (I7)
    get doc() {
      return state.doc.toString();
    },
  };
  const repl = {
    async evaluate(c) {
      r.starts.push(c);
      await new Promise((res) => gates.push(res));
      try {
        if (c.includes(BAD)) throw new Error('oops is not a function');
        r.heard = { code: c, gain: gainOf(c) }; // setPattern: the new pattern plays
        try {
          applied.evaluated(c, slotsFor(c)); // afterEval
        } catch (e) {
          r.thrown.push(e.message);
          throw e;
        }
        return {};
      } catch {
        return undefined; // the repl logs the error and returns nothing
      }
    },
  };
  applied.checkpoint();
  applied.evaluating();
  applied.evaluated(code, slotsFor(code));

  // ---- the loop, as in the plan ----
  let evaluating = null;
  let nextCode = null;
  function evaluate(code) {
    applied.checkpoint();
    nextCode = code;
    evaluating ??= (async () => {
      while (nextCode !== null) {
        const c = nextCode;
        nextCode = null;
        applied.evaluating();
        const pattern = await repl.evaluate(c, false);
        if (!pattern) {
          const retry = applied.failed(c);
          if (retry !== null && nextCode === null) {
            applied.checkpoint();
            nextCode = retry;
          }
          continue;
        }
      }
      evaluating = null;
    })();
  }

  // I5 after every step: every map is as long as the text it starts from, and the editor is pending(playing)
  const consistent = () => expect(r.lengths()).toEqual([true, true, true, true]);
  Object.assign(r, {
    type(spec) {
      applied.typed(edit(spec).changes);
      consistent();
    },
    applyTyped() {
      evaluate(applied.applyAll(state.doc.toString()));
      consistent();
    },
    panel(spec, opts) {
      const res = applied.panel(edit(spec).changes, state.doc.toString(), opts);
      if (res.live) for (const { value } of res.live) r.heard.gain = String(value);
      else evaluate(res.code);
      consistent();
      return res;
    },
    drag(v) {
      const [a, b] = gainRange(state.doc.toString());
      return r.panel({ from: a, to: b, insert: v });
    },
    // ⌘Z / ⌘⇧Z: CodeMirror history writes it at once, so it goes through panel() like a panel edit
    undo(spec) {
      return r.panel(spec, { undo: true });
    },
    mute(name = 'kick') {
      const i = state.doc.toString().indexOf(name);
      return r.panel({ from: i, to: i, insert: '_' });
    },
    async finish() {
      gates.shift()();
      await flush();
    },
    async settle() {
      for (let n = 0; gates.length; n++) {
        if (n > 20) throw new Error('the evaluations never settle');
        await r.finish();
      }
    },
    // what plays: the last installed code with the live number heard since
    plays() {
      if (r.heard.gain === null) return r.heard.code;
      const [a, b] = gainRange(r.heard.code);
      return r.heard.code.slice(0, a) + r.heard.gain + r.heard.code.slice(b);
    },
    lengths() {
      const a = applied;
      return [
        a.sinceEval.newLength === a.playing.length,
        a.pending.length === a.playing.length,
        a.pending.newLength === state.doc.length,
        a.pending.newLength === state.doc.length && a.pending.apply(a.playing).toString() === state.doc.toString(),
      ];
    },
  });
  return r;
}

describe('the engine loop, Task 11', () => {
  // Nothing waits. I1: the code is what plays (dirty only for unapplied typing, which leaves it so). I5: lengths.
  // I7: evaluated never threw for a request the loop made.
  const settled = (r, { typed = false } = {}) => {
    expect(r.thrown).toEqual([]);
    expect(r.applied.checkpoints).toEqual([]);
    expect(r.applied.code).toBe(r.plays());
    expect(r.applied.dirty).toBe(typed);
    if (!typed) expect(r.applied.code).toBe(r.doc);
    expect(r.lengths()).toEqual([true, true, true, true]);
  };
  // I6 (and I2): the next drag is heard at once, with no evaluation, and the code says so
  const liveNext = (r) => {
    expect(r.drag('0.9').live).toEqual([{ id: 'g', value: 0.9, control: 'gain' }]);
    expect(r.applied.code).toBe(r.plays());
  };
  const end = (r) => ({ from: r.doc.length, to: r.doc.length });

  it('S1: Q running, a broken Ctrl+Enter T queued, a drag supersedes T and fails with it', async () => {
    const r = rig();
    r.mute(); // Q
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T waits
    expect(r.drag('0.3').live).toBeNull(); // D supersedes T
    await r.finish(); // Q done
    await r.settle(); // D fails, the fall-back runs
    expect(r.starts.map((c) => c.includes(BAD))).toEqual([false, true, false]);
    expect(r.plays()).toBe('_' + CODE.replace('.8', '0.3')); // muted, dragged: both heard
    settled(r, { typed: true });
    liveNext(r);
  });

  it('S1 with a valid T: the drag and T are heard, nothing waits', async () => {
    const r = rig();
    r.mute();
    r.type({ ...end(r), insert: '.fast(2)' });
    r.applyTyped();
    r.drag('0.3');
    await r.settle();
    expect(r.plays()).toBe('_' + CODE.replace('.8', '0.3') + '.fast(2)');
    settled(r);
    liveNext(r);
  });

  it('S2: T running, a drag queued: T fails, the queued request fails, the fall-back plays the drag', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T running
    r.drag('0.3');
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.3'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('S3: T running, a two-step drag (a real drag): the fall-back keeps the last step', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped();
    r.drag('0.3');
    r.drag('0.6');
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.6'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('S3b: a mute while T runs is heard after T fails', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped();
    r.mute();
    await r.settle();
    expect(r.plays()).toBe('_' + CODE);
    settled(r, { typed: true });
    liveNext(r);
  });

  it('S4: a drag in text only T brought in stays typed; the next panel edit is not broken', async () => {
    const base = 'bass: note("c2 eb2").lpf(600)\nlead: note("e4")';
    const r = rig(base);
    r.type({ from: 0, to: 0, insert: 'kick: s("bd*4").gain(.8)' + BAD + '\n' });
    r.applyTyped();
    r.drag('0.3'); // gain exists only in T's text
    await r.settle();
    expect(r.plays()).toBe(base);
    settled(r, { typed: true });
    expect(r.doc).toContain('.gain(0.3)' + BAD); // the drag stays in the typed text
    expect(r.mute('lead').code.includes(BAD)).toBe(false);
    await r.settle();
    expect(r.plays()).toBe(base.replace('lead', '_lead'));
    settled(r, { typed: true });
  });

  it('S4-edge: a mute right at the edge of typed text applies only the mute', async () => {
    const base = 'bass: note("c2 eb2").lpf(600)';
    const r = rig(base);
    r.type({ from: 0, to: 0, insert: 'kick: s("bd*4").gain(.8)' + BAD + '\n' });
    r.applyTyped();
    r.drag('0.3');
    await r.settle();
    settled(r, { typed: true });
    expect(r.mute('bass').code).toBe('_' + base); // not the broken editor text
    await r.settle();
    expect(r.plays()).toBe('_' + base);
    settled(r, { typed: true });
  });

  it('S5: the same code requested twice shares one evaluation and leaves live numbers (I4)', async () => {
    const r = rig();
    r.mute(); // X running
    r.applyTyped();
    r.applyTyped(); // C twice, nothing typed
    await r.settle();
    expect(r.starts).toHaveLength(2);
    settled(r);
    liveNext(r);
  });

  it('S6: a drag back to an earlier value inside one evaluation leaves live numbers (I4)', async () => {
    const r = rig();
    r.mute();
    r.drag('0.3');
    r.drag('0.5');
    r.drag('0.3');
    await r.settle();
    expect(r.plays()).toBe('_' + CODE.replace('.8', '0.3'));
    settled(r);
    liveNext(r);
  });

  it('X1: a valid Ctrl+Enter T1 running, a broken T2 waiting: T2 falls back to T1', async () => {
    const r = rig();
    r.type({ ...end(r), insert: '.fast(2)' });
    r.applyTyped(); // T1 running
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T2 waits
    await r.settle();
    expect(r.starts.map((c) => c.includes(BAD))).toEqual([false, true]);
    expect(r.plays()).toBe(CODE + '.fast(2)');
    settled(r, { typed: true });
    liveNext(r);
  });

  it('X2: a broken T1 running, the fixed T2 waiting: T2 decides and plays', async () => {
    const r = rig();
    r.mute();
    await r.settle();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T1 running
    r.type({ from: r.doc.length - BAD.length, to: r.doc.length, insert: '.fast(2)' }); // the fix
    r.applyTyped(); // T2 waits
    await r.settle();
    expect(r.plays()).toBe('_' + CODE + '.fast(2)');
    settled(r);
    liveNext(r);
  });

  it('X2b: as X2 with a drag during T1: the fixed T2 is not undone by a stale fall-back', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T1 running
    r.drag('0.3'); // D waits, carrying T1
    r.type({ from: r.doc.length - BAD.length, to: r.doc.length, insert: '.fast(2)' });
    r.applyTyped(); // T2 supersedes D
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.3') + '.fast(2)');
    settled(r);
    liveNext(r);
  });

  it('X3: undo of the broken typing while T runs (a panel edit) plays the undone code', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T running
    r.undo({ from: r.doc.length - BAD.length, to: r.doc.length, insert: '' }); // ⌘Z
    await r.settle();
    expect(r.plays()).toBe(CODE);
    settled(r);
    liveNext(r);
  });

  it('X4: after a fall-back, the next panel edit builds on it', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped();
    r.drag('0.3');
    await r.settle();
    settled(r, { typed: true });
    r.mute();
    await r.settle();
    expect(r.plays()).toBe('_' + CODE.replace('.8', '0.3'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('X4b: the fall-back itself fails: the code returns to what plays, and it ends', async () => {
    const r = rig('kick: s("bd*4").gain(.8)' + BAD); // evaluated once, fails from now on
    r.drag('0.3'); // live
    r.type({ from: 0, to: 0, insert: '// x\n' });
    r.applyTyped();
    r.drag('0.4'); // not live while T runs
    await r.settle();
    expect(r.plays()).toBe('kick: s("bd*4").gain(0.3)' + BAD);
    settled(r, { typed: true });
    // The drag to 0.4 is unapplied text now (its evaluation failed): a drag on that number overlaps it (I6's
    // exception), so it applies the editor text, which fails, and the code is again what plays.
    expect(r.drag('0.9').live).toBeNull();
    await r.settle();
    expect(r.plays()).toBe('kick: s("bd*4").gain(0.3)' + BAD);
    settled(r, { typed: true });
  });

  it('X5: a mute at the edge of unapplied typing applies only the mute', async () => {
    const r = rig();
    const bass = r.doc.indexOf('bass');
    r.type({ from: bass, to: bass, insert: 'hat: s("hh")' + BAD + '\n' }); // a new broken line right before bass
    expect(r.mute('bass').code).toBe(CODE.replace('bass', '_bass'));
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('bass', '_bass'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('X5b: the same mute with the typing not adjacent', async () => {
    const r = rig();
    const eol = r.doc.indexOf('\n');
    r.type({ from: eol, to: eol, insert: '\nhat: s("hh")' + BAD });
    expect(r.mute('bass').code).toBe(CODE.replace('bass', '_bass'));
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('bass', '_bass'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('X6: two broken Ctrl+Enter with a drag between fall back to the code before the first, with the drag', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T1 running
    r.drag('0.3');
    r.type({ from: 0, to: 0, insert: '// x\n' });
    r.applyTyped(); // T2, still broken, supersedes the drag
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.3'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('X7: a drag away and back while T runs: T fails, nothing to re-evaluate, the next drag is live', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped();
    r.drag('0.3');
    r.drag('.8');
    await r.settle();
    expect(r.starts).toHaveLength(2); // T, then the last drag's request; the fall-back is what plays
    expect(r.plays()).toBe(CODE);
    settled(r, { typed: true });
    liveNext(r);
  });

  it('U2: a mute running, a broken redo waiting: the mute plays and the code keeps it', async () => {
    const r = rig();
    r.mute(); // M running
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z waits
    await r.settle();
    expect(r.plays()).toBe('_' + CODE);
    settled(r, { typed: true });
    liveNext(r);
  });

  it('U3: a broken redo running, then Ctrl+Enter with nothing typed: each fails once', async () => {
    const r = rig();
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z running
    r.applyTyped(); // the same code again
    await r.settle();
    expect(r.starts).toHaveLength(2); // the code that just failed is not tried again
    expect(r.plays()).toBe(CODE);
    settled(r, { typed: true });
    liveNext(r);
  });

  it('R1: a request after a valid Ctrl+Enter succeeds: a later broken Ctrl+Enter falls back to it', async () => {
    const r = rig();
    r.type({ ...end(r), insert: '.fast(2)' });
    r.applyTyped(); // T running
    r.drag('0.3'); // D waits, carrying T
    await r.settle();
    expect(r.starts).toHaveLength(2);
    expect(r.plays()).toBe(CODE.replace('.8', '0.3') + '.fast(2)');
    settled(r);
    r.type({ ...end(r), insert: BAD });
    r.applyTyped();
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.3') + '.fast(2)'); // not the code before T
    settled(r, { typed: true });
    liveNext(r);
  });

  it('R2: T1 succeeds while a broken T2 waits: T2 falls back to T1 plus the mute made since', async () => {
    const r = rig();
    r.type({ ...end(r), insert: '.fast(2)' });
    r.applyTyped(); // T1 running
    r.mute(); // M waits, carrying T1
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T2 supersedes M
    await r.settle();
    expect(r.starts.map((c) => c.includes(BAD))).toEqual([false, true, false]);
    expect(r.plays()).toBe('_' + CODE + '.fast(2)');
    settled(r, { typed: true });
    liveNext(r);
  });

  it('U1: a redo that brings back broken code fails: the code returns to what plays', async () => {
    const r = rig();
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z
    await r.settle();
    expect(r.plays()).toBe(CODE);
    settled(r, { typed: true });
    expect(r.doc).toBe(CODE + BAD);
    liveNext(r);
  });

  // ---- undo and redo: written at once like panel edits, but text the user wrote, so they can break the code ----
  it('Y1: a drag while a broken redo evaluates is heard after the redo fails', async () => {
    const r = rig();
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z running
    r.drag('0.3'); // not live: an evaluation is in flight
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.3'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('Y1 control: the same drag while a broken Ctrl+Enter evaluates', async () => {
    const r = rig();
    r.type({ ...end(r), insert: BAD });
    r.applyTyped();
    r.drag('0.3');
    await r.settle();
    expect(r.plays()).toBe(CODE.replace('.8', '0.3'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('Y2: a mute running, a broken redo waiting, a second mute: both mutes are heard', async () => {
    const r = rig();
    r.mute(); // M1 running
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z waits
    r.mute('bass'); // M2 supersedes it
    await r.settle();
    expect(r.plays()).toBe('_' + CODE.replace('bass', '_bass'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('Y2b: a mute running, a second mute, then a broken redo: both mutes are heard', async () => {
    const r = rig();
    r.mute(); // M1 running
    r.mute('bass'); // M2 waits
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z supersedes it
    await r.settle();
    expect(r.plays()).toBe('_' + CODE.replace('bass', '_bass'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('Y3: a tempo change (heard) while a broken redo waits stays in the code', async () => {
    const r = rig();
    r.mute(); // M running
    r.undo({ ...end(r), insert: BAD }); // ⌘⇧Z waits
    const i = r.doc.indexOf('lpf(') + 4;
    r.panel({ from: i, to: r.doc.indexOf(')', i), insert: '700' }, { heard: true }); // the caller set it on the scheduler
    await r.settle();
    expect(r.applied.code).toContain('lpf(700)');
    expect(r.plays()).toBe('_' + CODE.replace('600', '700'));
    settled(r, { typed: true });
    liveNext(r);
  });

  it('Y4: undo of a failed redo leaves nothing unapplied', async () => {
    const r = rig();
    r.undo({ ...end(r), insert: BAD });
    await r.settle();
    settled(r, { typed: true });
    r.undo({ from: r.doc.length - BAD.length, to: r.doc.length, insert: '' }); // ⌘Z
    await r.settle();
    expect(r.plays()).toBe(CODE);
    settled(r);
    liveNext(r);
  });

  it('Y5: an undo of a drag while a broken Ctrl+Enter runs is heard after it fails', async () => {
    const r = rig();
    r.drag('0.3'); // live
    r.type({ ...end(r), insert: BAD });
    r.applyTyped(); // T running
    const [a, b] = [r.doc.indexOf('0.3'), r.doc.indexOf('0.3') + 3];
    r.undo({ from: a, to: b, insert: '.8' }); // ⌘Z of the drag
    await r.settle();
    expect(r.plays()).toBe(CODE);
    settled(r, { typed: true });
    liveNext(r);
  });

  it('Y9: random interleavings settle with the code as what plays', async () => {
    const ops = ['mute', 'drag', 'typeBad', 'typeOk', 'apply', 'redoBad', 'undoBad', 'finish'];
    let seed = 7;
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let run = 0; run < 400; run++) {
      const r = rig();
      const log = [];
      try {
        for (let k = 0; k < 8; k++) {
          const op = ops[rnd(ops.length)];
          log.push(op);
          const bass = r.doc.indexOf('bass');
          if (op === 'mute' && bass >= 0) r.panel({ from: bass, to: bass, insert: '_' });
          if (op === 'drag') r.drag(['0.1', '0.2', '0.3'][rnd(3)]);
          if (op === 'typeBad') r.type({ ...end(r), insert: BAD });
          if (op === 'typeOk') r.type({ from: 0, to: 0, insert: '//\n' });
          if (op === 'apply') r.applyTyped();
          if (op === 'redoBad') r.undo({ ...end(r), insert: BAD });
          const bad = r.doc.lastIndexOf(BAD);
          if (op === 'undoBad' && bad >= 0) r.undo({ from: bad, to: bad + BAD.length, insert: '' });
          if (op === 'finish' && r.applied.checkpoints.length) await r.finish();
        }
        await r.settle();
        settled(r, { typed: r.applied.code !== r.doc });
        expect(r.applied.code.includes(BAD)).toBe(false);
      } catch (e) {
        throw new Error(`run ${run} (${log.join(' ')}): ${e.message}`);
      }
    }
  });
});
