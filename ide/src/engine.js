// The code ⇄ panel binding engine. Strudel's own editor and repl (StrudelMirror) play the song; this module
// keeps what the panels show (the model of the editor text) and what plays (Applied) in step:
// - typed code waits for Ctrl+Enter / ⌘↵, panel edits apply at once, one undo history covers both;
// - a panel's number change sets a live value read at query time, so the next scheduler tick hears it with no
//   re-evaluation and the code keeps a plain number (live.js); other panel edits re-evaluate the playing code;
// - every panel edit is one CodeMirror transaction on exact ranges, dispatched in the input event; a drag is
//   one undo step.
import { Annotation, ChangeSet, Compartment, Prec, StateEffect, Transaction } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { silence } from '@strudel/core';
import { StrudelMirror, initEditor } from '@strudel/codemirror';
import { transpiler } from '@strudel/transpiler';
import { getAudioContext, initAudio, webaudioOutput } from '@strudel/webaudio';
import { Applied } from './applied.js';
import { createEvalLoop } from './evalloop.js';
import { LATENCY_S, TICK_MS, createClockTime, createWorkerTimer } from './clock.js';
import { changedRanges, codeMarks, modelMarks, setActive, setFlash, setHover, setModelMarks } from './codeview.js';
import { beginTracks, endTracks, liveValues, soloed } from './live.js';
import { parseSong } from './model.js';
import { loadStrudel } from './strudel.js';

const panelEdit = Annotation.define(); // { heard, t0, quiet }: a panel wrote this

export function createEngine({ root, onModel, onStatus, onToggle, onRun, onScheduled, onEdit, onEvaluated, onCursor, onLoad }) {
  const audioNow = () => getAudioContext().currentTime;
  const clockTime = createClockTime(audioNow);
  const worker = new Worker(new URL('./tick-worker.js', import.meta.url), { type: 'module' });
  const timer = createWorkerTimer(worker, clockTime);
  // A timer worker that fails to load or dies stops playback after the first window: say so.
  worker.onerror = (e) => onStatus?.({ timer: `the playback timer failed: ${e.message || 'worker error'}` });
  worker.onmessageerror = () => onStatus?.({ timer: 'the playback timer failed: unreadable message' });
  let applied = new Applied('');
  let model = parseSong('');
  let stale = false; // the code does not parse: the model's ranges are old, so panels do not write
  let selected = null;
  let audioReady;
  const keymaps = []; // bindings added by the panels (Keys), at the editor's highest precedence
  const keys = new Compartment();
  const ourKeys = () =>
    Prec.highest(
      keymap.of([
        { key: 'Mod-Enter', run: () => (applyTyped(), true) },
        { key: 'Mod-.', run: () => (stop(), true) },
        ...keymaps,
      ]),
    );

  const editor = new StrudelMirror({
    root,
    initialCode: '',
    bgFill: false,
    transpiler,
    getTime: clockTime.get,
    setInterval: timer.setInterval,
    clearInterval: timer.clearInterval,
    onSchedule: (hap, t, cps) => {
      onScheduled?.(t, audioNow());
      heardCheck(hap);
      return webaudioOutput(hap, t, cps);
    },
    prebake: () =>
      loadStrudel().then((failed) => {
        if (failed.length) onStatus?.({ error: `sounds not loaded: ${failed.join(' · ')}` });
      }),
    beforeEval: beginTracks,
    afterEval: ({ meta }) => {
      const code = loop.inFlight; // not `code`: empty code is evaluated as silence; null: a song was loaded meanwhile
      if (code === null) return;
      endTracks();
      applied.evaluated(code, meta?.liveSlots ?? []);
    },
    onToggle: (started) => onToggle?.(started),
  });
  editor.repl.scheduler.latency = LATENCY_S;
  // StrudelMirror's Ctrl+Enter / Ctrl+. call these; ⌘↵ and ⌘. are bound below.
  editor.evaluate = () => applyTyped();
  editor.stop = () => stop();
  editor.highlight = () => {};
  editor.setFontSize(12.5);
  editor.setFontFamily('var(--mono)');
  const view = () => editor.editor;

  // ---- evaluation: one at a time, always the newest playing code (evalloop.js) ----
  let tempo = null; // { cps, seq }: the last heard tempo edit and the request count at that moment
  // Empty code cannot go through repl.evaluate (it throws 'no code to evaluate' before its try): it is silence.
  // Same steps as an evaluation: the pattern becomes silence (a hush; playback keeps running), no error left over.
  async function evaluateSilence(c) {
    beginTracks();
    const pattern = await editor.repl.setPattern(silence, false);
    editor.repl.state.evalError = undefined;
    endTracks();
    applied.evaluated(c, []);
    return pattern;
  }
  const loop = createEvalLoop({
    applied: () => applied,
    evaluate: (c) => editor.repl.evaluate(c, false),
    silence: evaluateSilence,
    error: () => editor.repl.state.evalError?.message,
    say: (evaluation) => onStatus?.({ evaluation }),
    installed(s) {
      if (evalWatch && s >= evalWatch.seq) evalWatch.applyMs = performance.now() - evalWatch.t0;
      // A tempo edit is heard at once, but an evaluation requested before it still carries `setcpm(old)` in its
      // code and would jump the tempo back while the code shows the new one: set the edited tempo again.
      if (!tempo) return;
      if (s <= tempo.seq) editor.repl.scheduler.setCps(tempo.cps);
      else tempo = null; // a request made after the edit has succeeded: its code has the new tempo
    },
    evaluated: (pattern) => onEvaluated?.(pattern),
  });
  const evaluate = loop.request;

  // ---- how long a panel edit takes to be heard (playback_sessions.max_edit_*_ms) ----
  // A live value is heard with the first scheduled event that carries it; an evaluated edit with the first
  // event scheduled after its pattern is installed.
  let liveWatch = null; // { t0, docMs, applyMs, control, value }
  let evalWatch = null; // { t0, docMs, seq, applyMs? }
  const report = (w) => onEdit?.({ docMs: w.docMs, applyMs: w.applyMs, heardMs: performance.now() - w.t0 });
  function heardCheck(hap) {
    if (liveWatch && hap.value?.[liveWatch.control] === liveWatch.value) {
      report(liveWatch);
      liveWatch = null;
    }
    if (evalWatch?.applyMs !== undefined) {
      report(evalWatch);
      evalWatch = null;
    }
  }

  // Panel edits, undo and redo apply at once: a live value, else an evaluation of the playing code.
  // `undo`: an undo or redo, which gets its own fall-back if it fails to evaluate (Applied.panel, Task 6).
  function panelChange(tr, { heard = false, undo = false, t0, quiet }) {
    const result = applied.panel(tr.changes, tr.newDoc.toString(), { heard, undo });
    if (result.live) for (const { id, value } of result.live) liveValues[id] = value;
    const playing = editor.repl.scheduler.started;
    if (heard && !result.live) tempo = { cps: editor.repl.scheduler.cps, seq: loop.requested }; // the caller's setCps already ran
    const run = !result.live && !heard && playing ? evaluate(result.code) : null;
    if (quiet || t0 === undefined || !playing) return;
    const docMs = performance.now() - t0; // the code is already updated: this runs inside dispatch
    if (run) evalWatch = { t0, docMs, seq: run.seq };
    else if (result.live) liveWatch = { t0, docMs, applyMs: docMs, control: result.live[0].control, value: result.live[0].value };
    else evalWatch = { t0, docMs, seq: 0, applyMs: docMs }; // tempo: heard with the next scheduled event
  }

  // The model always describes the code now: a panel's next edit right after its last one (a drag, before the
  // update listener's microtask has run) still writes exact ranges.
  let parsedDoc = null;
  let parseError = null;
  function parse() {
    const doc = view().state.doc;
    if (doc === parsedDoc) return;
    parsedDoc = doc;
    const next = parseSong(doc.toString());
    parseError = next.error;
    stale = Boolean(next.error);
    if (!stale) model = next; // on a syntax error the panels keep the last good song, read-only
  }

  function remodel() {
    parse();
    // On a syntax error the marks are not rebuilt from the old model's ranges; CodeMirror maps the old marks.
    if (!stale) view().dispatch({ effects: setModelMarks.of(modelMarks(model, view().state.doc.toString(), selected)) });
    onModel?.(model, parseError);
  }

  // Sorts every change of the code: panel edits, undo/redo, typing.
  const listener = EditorView.updateListener.of((update) => {
    if (update.selectionSet) {
      const head = update.state.selection.main.head;
      const line = update.state.doc.lineAt(head);
      queueMicrotask(() => onCursor?.({ pos: head, line: line.number, col: head - line.from + 1 }));
    }
    if (!update.docChanged) return;
    const flash = [];
    for (const tr of update.transactions) {
      if (!tr.docChanged) continue;
      const panel = tr.annotation(panelEdit);
      if (panel || tr.isUserEvent('undo') || tr.isUserEvent('redo')) {
        panelChange(tr, panel ?? { undo: true });
        if (!panel?.quiet) flash.push(...changedRanges(tr.changes, tr.newDoc));
      } else applied.typed(tr.changes);
    }
    // An update listener may not dispatch; marks and panels follow before the next frame is drawn.
    queueMicrotask(() => {
      remodel();
      if (flash.length) view().dispatch({ effects: setFlash.of(flash) });
    });
  });

  // Our settings on Strudel's editor view: our marks replace Strudel's pattern highlighting and whole-editor
  // flash (those place marks at positions of the evaluated code, which differ from the editor's while typed
  // edits wait); ⌘↵ and ⌘. sit above Strudel's keymap, where Mod-Enter is insertBlankLine.
  function configure() {
    editor.reconfigureExtension('isPatternHighlightingEnabled', false);
    editor.reconfigureExtension('isFlashEnabled', false);
    view().dispatch({ effects: StateEffect.appendConfig.of([codeMarks, listener, keys.of(ourKeys())]) });
  }
  configure();

  // A fresh editor for a newly opened song, so its undo history starts empty and ⌘Z never reaches the
  // previous song. Built the way StrudelMirror's constructor builds its view (codemirror.mjs, StrudelMirror).
  function mount(code) {
    editor.editor.destroy();
    editor.editor = initEditor({
      root,
      initialCode: code,
      onChange: (v) => {
        if (v.docChanged) {
          editor.code = v.state.doc.toString();
          editor.repl.setCode?.(editor.code);
        }
      },
      onEvaluate: () => editor.evaluate(),
      onStop: () => editor.stop(),
    });
    editor.code = code;
    configure();
  }

  // A panel edit: `changes` on the current code, dispatched now (the code updates in this frame).
  // `heard: true` when the caller already made it audible (tempo). `t0` is the input event's time.
  // Returns whether it was written (not while the code has a syntax error).
  function edit(changes, { heard = false, t0 } = {}) {
    parse();
    if (stale || !changes || (Array.isArray(changes) && changes.length === 0)) return false;
    view().dispatch({ changes, annotations: panelEdit.of({ heard, t0 }), userEvent: 'input.panel' });
    return true;
  }

  // A drag: every move is written at once but kept out of the undo history; when it ends, one recorded change
  // goes from the text before the drag to the text after it, so ⌘Z undoes the whole drag.
  function beginDrag() {
    const start = view().state.doc;
    let total = ChangeSet.empty(start.length);
    return {
      edit(changes, { heard = false, t0 } = {}) {
        parse();
        if (stale || !changes) return false;
        const tr = view().state.update({
          changes,
          annotations: [panelEdit.of({ heard, t0 }), Transaction.addToHistory.of(false)],
          userEvent: 'input.panel',
        });
        if (tr.changes.empty) return false;
        view().dispatch(tr);
        total = total.compose(tr.changes);
        return true;
      },
      end() {
        const v = view();
        if (total.empty || !total.apply(start).eq(v.state.doc)) return; // something else changed the code
        const quiet = panelEdit.of({ quiet: true });
        v.dispatch({ changes: total.invert(start), annotations: [quiet, Transaction.addToHistory.of(false)] });
        v.dispatch({ changes: total, annotations: [quiet, isolateHistory.of('full')], userEvent: 'input.panel' });
      },
    };
  }

  // ---- transport ----
  function audio() {
    audioReady ??= initAudio(); // loads Strudel's AudioWorklets once
    return getAudioContext()
      .resume() // superdough's initAudio never resumes (superdough.mjs:304); called inside the click or key press
      .then(() => audioReady);
  }

  // Ctrl+Enter / ⌘↵: the typed code plays. When stopped, this starts playback.
  async function applyTyped() {
    if (!editor.repl.scheduler.started) return onRun?.();
    const flash = [];
    applied.pending.iterChangedRanges((_a, _b, fromB, toB) => flash.push([fromB, Math.max(toB, fromB + 1)]));
    view().dispatch({ effects: setFlash.of(flash) });
    await evaluate(applied.applyAll(view().state.doc.toString())).done;
  }

  // Play from stopped: the editor's code becomes the playing code and is evaluated without starting.
  // Returns the pattern, or null on an error (already reported).
  async function prepare() {
    await audio();
    await editor.prebaked;
    await evaluate(applied.applyAll(view().state.doc.toString())).done;
    return editor.repl.state.evalError ? null : editor.repl.scheduler.pattern;
  }

  // Evaluates what plays (never the typed code) when no evaluation has run yet, e.g. so Keys can take a
  // track's sound before playback starts. Returns whether the playing code evaluates.
  async function evaluateApplied() {
    await editor.prebaked;
    await evaluate(applied.code).done;
    return !editor.repl.state.evalError;
  }

  const start = () => editor.repl.start();
  function stop() {
    editor.repl.stop();
  }

  // The cycle (bar) being heard now, or null when stopped. From the Cyclist's own checkpoint: an event at cycle
  // c is scheduled at (c - checkpoint.cycles) / cps + checkpoint.seconds + latency (cyclist.mjs:100-107).
  function heardCycle() {
    const s = editor.repl.scheduler;
    return s.started ? s.checkpoint.cycles + (audioNow() - s.latency - s.checkpoint.seconds) * s.cps : null;
  }

  return {
    editor,
    get view() {
      return view();
    },
    timer,
    get model() {
      parse();
      return model;
    },
    get stale() {
      parse();
      return stale;
    },
    get applied() {
      return applied;
    },
    get playing() {
      return editor.repl.scheduler.started;
    },
    get cps() {
      return editor.repl.scheduler.cps;
    },
    setCps: (cps) => editor.repl.scheduler.setCps(cps),
    latencyMs: LATENCY_S * 1000,
    tickMs: TICK_MS,
    audio,
    audioTime: audioNow,
    prepare,
    evaluateApplied,
    start,
    stop,
    applyTyped,
    edit,
    beginDrag,
    heardCycle,
    // Bindings that must win over Strudel's keymap inside the editor (Keys' ⇧⌘K; Shift-Mod-k is deleteLine).
    addKeymap(bindings) {
      keymaps.push(...bindings);
      view().dispatch({ effects: keys.reconfigure(ourKeys()) });
    },
    // Opens a song's code in a fresh editor (nothing to undo, not applied until play).
    load(code) {
      if (editor.repl.scheduler.started) stop();
      soloed.clear(); // solo is never saved, so a song always opens unsoloed
      loop.reset(); // fence off evaluations of the previous song, queued or still awaiting
      tempo = liveWatch = evalWatch = null;
      mount(code);
      applied = new Applied(code);
      remodel();
      onCursor?.({ pos: 0, line: 1, col: 1 });
      view().focus();
      onLoad?.();
    },
    code: () => view().state.doc.toString(),
    select(name) {
      selected = name;
      remodel();
    },
    setActive: (ranges) => view().dispatch({ effects: setActive.of(ranges) }),
    setHover: (range) => view().dispatch({ effects: setHover.of(range) }),
    focus: () => view().focus(),
  };
}
