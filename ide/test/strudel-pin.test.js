// The Strudel clone must stay at the pinned commit with no local changes.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const clone = fileURLToPath(new URL('../../strudel', import.meta.url));
const git = (...args) => execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8' }).trim();

describe('Strudel clone', () => {
  it('uses the pinned revision', () => {
    const pin = readFileSync(new URL('../../strudel.rev', import.meta.url), 'utf8').trim();
    expect(git('rev-parse', 'HEAD')).toBe(pin);
  });

  it('has no local changes', () => {
    expect(git('status', '--porcelain')).toBe('');
  });
});
