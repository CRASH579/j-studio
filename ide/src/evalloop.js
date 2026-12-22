// The evaluation loop of the binding engine: one evaluation at a time, always the newest playing code.
// Pure of Strudel and the DOM so it can be tested: the engine hands it what evaluates.
//   applied()           the current Applied (a loaded song replaces it)
//   evaluate(code)      -> pattern | null (repl.evaluate; null when the code fails)
//   silence(code)       -> pattern: empty code is silence, not an evaluation (repl.evaluate throws on '')
//   error()             -> message of the last failed evaluation
//   say(message | null) -> status line: an evaluation error, or null when one resolved
//   installed(request)  an evaluation requested at `request` is now playing
//   evaluated(pattern)
export function createEvalLoop({ applied, evaluate, silence, error, say, installed, evaluated }) {
  let loop = null;
  let nextCode = null;
  let requested = 0; // evaluations asked for
  let retrying = null; // the fall-back code `applied.failed` asked to evaluate after a failed evaluation
  let generation = 0; // reset() bumps it: results of an evaluation started for the previous song are dropped
  let current = null; // { gen, code }: the evaluation in flight, so the repl's afterEval knows what it finished

  const sayNow = (message) => {
    try {
      say(message);
    } catch (err) {
      console.error(err); // the status line itself failed; the loop must go on
    }
  };

  async function step() {
    const c = nextCode;
    const s = requested;
    const gen = generation;
    nextCode = null;
    applied().evaluating();
    current = { gen, code: c };
    let pattern = null;
    let thrown = null;
    try {
      pattern = c.trim() ? await evaluate(c) : await silence(c);
    } catch (err) {
      thrown = err?.message ?? String(err);
    }
    if (gen !== generation) return; // a song was loaded meanwhile: this result belongs to the previous one
    if (!pattern) {
      // A failed evaluation (⌘↵, undo, redo) falls back to the last good code plus the panel edits made since;
      // evaluate that so those edits are heard. The error stays on the status line until the user's next
      // evaluation succeeds.
      const retry = applied().failed(c);
      if (retry !== null && nextCode === null) {
        applied().checkpoint();
        nextCode = retry;
        retrying = retry;
      }
      sayNow(thrown ?? error() ?? 'evaluation failed');
      return;
    }
    if (c !== retrying) sayNow(null);
    retrying = null;
    installed(s);
    evaluated(pattern);
  }

  return {
    // Queues `code` as the playing code. `done` settles when the loop is idle.
    request(code) {
      applied().checkpoint(); // `code` is the playing code now
      nextCode = code;
      const seq = ++requested;
      loop ??= (async () => {
        try {
          while (nextCode !== null) {
            try {
              await step();
            } catch (err) {
              sayNow(err?.message ?? String(err)); // e.g. a callback threw: say so, keep evaluating
            }
          }
        } finally {
          loop = null; // whatever happened, the next request starts a new loop
        }
      })();
      return { seq, done: loop };
    },
    // A song was loaded: queued code, a pending fall-back and the results in flight belong to the old song.
    reset() {
      generation++;
      nextCode = retrying = null;
    },
    get requested() {
      return requested;
    },
    // The evaluation in flight, if it still belongs to the song on screen.
    get inFlight() {
      return current && current.gen === generation ? current.code : null;
    },
  };
}
