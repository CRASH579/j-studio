import { describe, expect, it } from 'vitest';
import { createOwner } from '../src/owner.js';

function setup() {
  const state = { error: null };
  const status = (u) => Object.assign(state, u);
  return { state, status, owner: createOwner(status, () => state.error) };
}

describe('createOwner', () => {
  it('shows its error and clears it when the same action succeeds', () => {
    const { state, owner } = setup();
    owner.fail('could not play: x');
    expect(state.error).toBe('could not play: x');
    owner.ok();
    expect(state.error).toBeNull();
  });
  it('does not clear an error it did not raise or that another action replaced', () => {
    const { state, status, owner } = setup();
    status({ error: 'save failed' });
    owner.ok();
    expect(state.error).toBe('save failed');
    owner.fail('mine');
    status({ error: 'save failed' });
    owner.ok();
    expect(state.error).toBe('save failed');
  });
});
