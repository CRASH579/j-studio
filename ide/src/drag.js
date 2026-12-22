// Pointer drags for faders, knobs, the tempo box and notes (the mock's startDrag). Each move writes the code at
// once through the engine's drag; when the pointer is released the drag becomes one undo step.
let current = null;

// `move(event, edit)` runs for each pointer move; `edit(changes, opts)` writes them (engine.beginDrag().edit).
// Returns that edit function, for a change made at once on pointer down (adding a note, painting a step).
// `axis` sets the cursor while dragging: 'y', 'x', or null (painting steps keeps the pointer).
export function startDrag(event, engine, move, axis = 'y') {
  listen();
  finish(); // a drag still active ends first, so its moves reach the undo history
  const drag = engine.beginDrag();
  current = { move: (e) => move(e, drag.edit), end: drag.end };
  if (axis) document.body.classList.add(axis === 'x' ? 'dragging-x' : 'dragging');
  event.preventDefault();
  return drag.edit;
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  document.addEventListener('pointermove', (e) => current?.move(e));
  document.addEventListener('pointerup', finish);
  document.addEventListener('pointercancel', finish);
}

function finish() {
  current?.end();
  current = null;
  document.body.classList.remove('dragging', 'dragging-x');
}
