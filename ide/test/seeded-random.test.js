import { describe, it, expect } from 'vitest';
import { seededRandom } from '../src/seeded-random.js';

const take = (f, n) => Array.from({ length: n }, f);

describe('seededRandom', () => {
  it('same seed gives identical first 5 values', () => {
    expect(take(seededRandom(1), 5)).toEqual(take(seededRandom(1), 5));
  });
  it('seed 1 matches the mulberry32 reference values', () => {
    expect(take(seededRandom(1), 3)).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
  });
  it('different seeds differ', () => {
    expect(seededRandom(1)()).not.toBe(seededRandom(2)());
  });
  it('1000 values all in [0, 1)', () => {
    for (const v of take(seededRandom(7), 1000)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
