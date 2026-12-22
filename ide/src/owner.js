// One action's claim on the status line's error: `fail` shows it, `ok` clears it only when the action that
// raised it succeeds and the line still shows that very message (another module's later error is not ours to clear).
export function createOwner(status, current = () => undefined) {
  let mine = null;
  return {
    fail(message) {
      mine = message;
      status({ error: message });
    },
    ok() {
      if (mine === null) return;
      const message = mine;
      mine = null;
      if (current() === message) status({ error: null });
    },
  };
}
