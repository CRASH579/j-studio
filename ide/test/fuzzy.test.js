import { describe, expect, it } from 'vitest';
import { fuzzyFilter, fuzzyScore } from '../src/fuzzy.js';

describe('fuzzy', () => {
  it('needs every character in order', () => {
    expect(fuzzyScore('nb', 'night-bus')).not.toBeNull();
    expect(fuzzyScore('bn', 'night-bus')).toBeNull();
  });
  it('ranks word starts and runs first, keeps order for an empty query', () => {
    const songs = ['subnormal', 'night-bus', 'nebula'];
    expect(fuzzyFilter('nb', songs)).toEqual(['night-bus', 'nebula']); // the b of night-bus starts a word
    expect(fuzzyFilter('neb', songs)).toEqual(['nebula']);
    expect(fuzzyFilter('', songs)).toEqual(songs);
  });
});
