import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let handlers, classes;
beforeEach(() => {
  vi.resetModules();
  handlers = {};
  classes = new Set();
  globalThis.document = {
    addEventListener: (type, fn) => (handlers[type] = fn),
    body: { classList: { add: (c) => classes.add(c), remove: (...cs) => cs.forEach((c) => classes.delete(c)) } },
  };
});
afterEach(() => delete globalThis.document);

const engineWith = (log) => ({
  beginDrag: () => {
    const id = log.length;
    log.push(`begin${id}`);
    return { edit: () => {}, end: () => log.push(`end${id}`) };
  },
});
const ev = { preventDefault() {} };

describe('startDrag', () => {
  it('ends the drag on pointerup and on pointercancel', async () => {
    const { startDrag } = await import('../src/drag.js');
    for (const type of ['pointerup', 'pointercancel']) {
      const log = [];
      startDrag(ev, engineWith(log), () => {});
      expect(classes.has('dragging')).toBe(true);
      handlers[type]();
      expect(log).toEqual(['begin0', 'end0']);
      expect(classes.has('dragging')).toBe(false);
    }
  });
  it('ends an active drag before a new one begins', async () => {
    const { startDrag } = await import('../src/drag.js');
    const log = [];
    const engine = engineWith(log);
    startDrag(ev, engine, () => {});
    startDrag(ev, engine, () => {});
    expect(log).toEqual(['begin0', 'end0', 'begin2']);
  });
});
