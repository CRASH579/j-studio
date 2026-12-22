import { describe, expect, it } from 'vitest';
import { isAllowedOrigin, parseRenderQuery } from '../dev/m0-recorder.js';

describe('parseRenderQuery', () => {
  it('accepts a known engine and a plain tune name', () => {
    expect(parseRenderQuery('engine=webkit&name=giantSteps')).toEqual({ engine: 'webkit', name: 'giantSteps' });
  });

  it.each([
    'engine=firefox&name=giantSteps',
    'engine=chrome&name=../../etc/passwd',
    'engine=chrome&name=',
    'engine=chrome',
    `engine=chrome&name=${'a'.repeat(65)}`,
  ])('rejects %s', (query) => {
    expect(parseRenderQuery(query)).toBeNull();
  });
});

describe('isAllowedOrigin', () => {
  it.each([undefined, 'http://localhost:5173', 'http://127.0.0.1:5173'])('accepts %s', (origin) => {
    expect(isAllowedOrigin(origin)).toBe(true);
  });

  it.each(['https://evil.example', 'http://localhost:5174', 'null'])('rejects %s', (origin) => {
    expect(isAllowedOrigin(origin)).toBe(false);
  });
});
