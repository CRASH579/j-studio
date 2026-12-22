// What is playing versus what the editor shows (panel edits apply at once, typed code on Ctrl+Enter,
// one undo history). Typed edits collect in `pending`; a panel edit is rebased onto the playing code with
// CodeMirror's own change mapping, so it is heard without also applying half-typed code. Pure: needs only
// @codemirror/state, so it is unit-tested in Node.
//
// Three texts are in play: the evaluated code (whose positions the pattern's events and live numbers carry),
// the playing code (evaluated code plus live-number edits, which need no evaluation), and the editor text
// (playing code plus typing). `sinceEval` maps the first to the second, `pending` the second to the third.
//
// Evaluations run one at a time, newest request last, and the newest one to finish decides. While any wait, two
// more codes are kept, each with its own `pending` to the editor text: `good`, what plays (with every edit not
// yet heard as typed text), and one fall-back per undecided Ctrl+Enter, undo or redo (the code before it, with
// every panel edit made since). An undo or redo is written at once like a panel edit, but it is text the user wrote
// and can break the code like typing can. When the newest request fails, the code goes back to the oldest
// fall-back, evaluated if it is not what plays; if there is none, or it fails too, to `good`.
import { ChangeSet, Text } from '@codemirror/state';

const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;
const textOf = (code) => Text.of(code.split(/\r\n?|\n/)); // as CodeMirror splits lines
const empty = (text) => ChangeSet.empty(text.length);
const follow = (slots, changes) => slots.map((s) => ({ ...s, from: changes.mapPos(s.from, -1), to: changes.mapPos(s.to, 1) }));

// `changes` (on the editor text) moved onto a code the editor shows through `pending`: the edit on that code and
// its new `pending`, or null when the edit touches typed text that this code does not have.
function onCode({ playing, pending }, changes, editorAfter) {
  const back = pending.invert(playing); // editor text -> this code
  const edit = changes.map(back);
  const next = edit.apply(playing);
  for (const before of [false, true]) {
    // An insertion right at the edge of typed text maps to the same place as it: try it on either side.
    const p = pending.map(edit, before);
    if (p.apply(next).toString() === editorAfter) return { back, edit, playing: next, pending: p };
  }
  return null;
}

export class Applied {
  constructor(code) {
    this.playing = textOf(code); // the code the scheduler is playing (or will, once evaluated)
    this.pending = empty(this.playing); // playing -> editor text: typed, not yet applied
    this.sinceEval = empty(this.playing); // evaluated code -> playing code
    this.checkpoints = []; // codes sent to evaluation, each with the changes made since: [{ code, since, fallback }]
    // `fallback`: the newest fall-back when it was requested; the code carries the edit of that one and older ones.
    this.slots = []; // live numbers of the evaluated pattern, in playing coordinates: [{ id, from, to, control }]
    this.good = null; // what plays, while the playing code is not: { playing, pending, sinceEval, slots }
    this.fallbacks = []; // per undecided Ctrl+Enter, undo or redo, oldest first: { playing, pending }
    // ponytail: one per key press, unbounded under a held key during a long evaluation; prune the ones no waiting
    // request can decide if that ever shows in a profile.
  }

  get code() {
    return this.playing.toString();
  }

  get dirty() {
    return !this.pending.empty;
  }

  // Typed edit in the editor (a ChangeSet on the editor text).
  typed(changes) {
    for (const s of [this, this.good, ...this.fallbacks]) if (s) s.pending = s.pending.compose(changes);
  }

  // The playing code is about to be evaluated. Call right before sending `code` to evaluation.
  checkpoint() {
    this.checkpoints.push({ code: this.code, since: empty(this.playing), fallback: this.fallbacks.at(-1) ?? null });
  }

  // Changes to the playing code: every evaluated code still maps onto it.
  #advance(changes) {
    this.sinceEval = this.sinceEval.compose(changes);
    for (const c of this.checkpoints) c.since = c.since.compose(changes);
  }

  // The playing code is about to change in a way that needs an evaluation: keep what plays.
  #hold() {
    this.good ??= { playing: this.playing, pending: this.pending, sinceEval: this.sinceEval, slots: this.slots };
  }

  // Ctrl+Enter: the whole editor text becomes the playing code. Returns the code to evaluate.
  applyAll(editorCode) {
    this.#hold();
    this.fallbacks.push({ playing: this.playing, pending: this.pending });
    this.#advance(this.pending);
    this.playing = textOf(editorCode);
    this.pending = empty(this.playing);
    this.slots = [];
    return editorCode;
  }

  // A panel edit, undo or redo: `changes` is a ChangeSet on the editor text before the edit, and
  // `editorAfter` the editor text after it. `heard` means the caller already made it audible (tempo); `undo`
  // marks an undo or redo, which falls back like a Ctrl+Enter when its evaluation fails.
  // Returns { code, live }: `live` lists live numbers to set instead of evaluating, else `code` must be evaluated.
  panel(changes, editorAfter, { heard = false, undo = false } = {}) {
    const now = onCode(this, changes, editorAfter);
    if (!now) {
      // The edit touched text that was typed but not applied: apply the editor text as it is now.
      this.typed(changes);
      return { code: this.applyAll(editorAfter), live: null };
    }
    const live = heard ? [] : this.liveHits(changes, now.back);
    if (live === null) this.#hold();
    const g = this.good;
    // What plays takes an edit only once it is heard; until then it waits there as typed text.
    const onGood = g && live && onCode(g, changes, editorAfter);
    if (onGood) {
      const { playing, pending, edit } = onGood;
      Object.assign(g, { playing, pending, sinceEval: g.sinceEval.compose(edit), slots: follow(g.slots, edit) });
    } else if (g) g.pending = g.pending.compose(changes);
    for (const f of this.fallbacks) {
      // A failed Ctrl+Enter, undo or redo falls back to the code with this edit, unless it lies in text only one
      // of those brought in: then it stays typed text there.
      const r = onCode(f, changes, editorAfter);
      if (r) Object.assign(f, { playing: r.playing, pending: r.pending });
      else f.pending = f.pending.compose(changes);
    }
    if (live === null && undo) this.fallbacks.push({ playing: this.playing, pending: this.pending.compose(changes) });
    this.#advance(now.edit);
    this.playing = now.playing;
    this.pending = now.pending;
    this.slots = follow(this.slots, now.edit);
    return { code: this.code, live };
  }

  // Each replaced range that is exactly a live number and stays a number. Null if any change is not.
  liveHits(changes, back) {
    const hits = [];
    let ok = true;
    changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      const text = inserted.toString();
      const from = back.mapPos(fromA, -1);
      const to = back.mapPos(toA, 1);
      const slot = this.slots.find((s) => s.from === from && s.to === to);
      if (slot && NUMBER.test(text)) hits.push({ id: slot.id, value: Number(text), control: slot.control });
      else ok = false;
    });
    return ok && hits.length ? hits : null;
  }

  // An evaluation is starting: its pattern replaces the one whose live numbers we hold.
  // The engine runs one evaluation at a time and always the newest request, so the older ones are dropped here.
  evaluating() {
    this.slots = [];
    this.checkpoints = this.checkpoints.slice(-1);
  }

  // Evaluation of `code` finished and its pattern plays. `slots` are in its own positions.
  evaluated(code, slots) {
    // The oldest request for this code: a code requested twice finishes twice, once per checkpoint.
    const at = this.checkpoints.findIndex((c) => c.code === code);
    if (at < 0) throw new Error('Applied.evaluated: this code was never checkpointed before it was evaluated');
    const { since, fallback } = this.checkpoints[at];
    this.checkpoints = this.checkpoints.slice(at + 1);
    this.sinceEval = since;
    this.fallbacks = this.fallbacks.slice(this.fallbacks.indexOf(fallback) + 1); // the Ctrl+Enter texts it carries are good
    if (this.checkpoints.length === 0) {
      this.slots = follow(slots, since);
      this.good = null; // the playing code is what plays
      return;
    }
    // A newer request waits. Live numbers stay off: a drag now would be heard on this pattern but lost (or
    // misplaced) when the newer one replaces it, so it gets `live: null` and is evaluated with the newest code.
    // What plays is this code; every edit since waits on that request.
    // ponytail: a tempo edit (`heard`) made since is heard but waits here as typed text too, so if `good` is restored
    // directly the editor shows it unapplied; tracking heard edits per request would fix it.
    this.slots = [];
    const playing = textOf(code);
    this.good = { playing, pending: since.compose(this.pending), sinceEval: empty(playing), slots };
  }

  // Evaluation of `code` failed. Returns the code to evaluate next, or null. While a newer request waits, it
  // decides. Otherwise the code goes back to the oldest fall-back (the code before the Ctrl+Enter, undo or redo,
  // with every panel edit since) and returns it when it is not what plays, so those edits are heard; with no
  // fall-back, or when that one fails too, back to what plays. The engine queues the returned code only if nothing
  // newer waits:
  // `const retry = applied.failed(c); if (retry !== null && nextCode === null) { applied.checkpoint(); nextCode = retry; }`
  failed(code) {
    const at = this.checkpoints.findIndex((c) => c.code === code);
    if (at >= 0) this.checkpoints = this.checkpoints.slice(at + 1);
    const g = this.good;
    if (this.checkpoints.length || !g) return null;
    const f = this.fallbacks[0];
    this.fallbacks = [];
    if (f && !f.playing.eq(g.playing)) {
      this.playing = f.playing;
      this.pending = f.pending;
      this.sinceEval = g.sinceEval.compose(g.pending).compose(f.pending.invert(f.playing)); // `good` stays: it still plays
      this.slots = [];
      return this.code;
    }
    const pending = f?.playing.eq(g.playing) ? f.pending : g.pending; // the fall-back's has the panel edits applied
    Object.assign(this, { playing: g.playing, pending, sinceEval: g.sinceEval, slots: g.slots, good: null });
    return null;
  }

  // Editor position of a position in the evaluated code (where the pattern's events point).
  toEditor(pos, assoc = -1) {
    return this.pending.mapPos(this.sinceEval.mapPos(pos, assoc), assoc);
  }
}
