import { describe, expect, it } from 'vitest';
import { encodeWavFloat32 } from '../src/wav.js';

describe('encodeWavFloat32', () => {
  const left = new Float32Array([0, 0.5, 1.25]);
  const right = new Float32Array([0, -0.5, -1.25]);
  const view = new DataView(encodeWavFloat32([left, right], 48000));
  const text = (offset, length) => String.fromCharCode(...new Uint8Array(view.buffer, offset, length));

  it('writes a 32-bit float WAV header', () => {
    expect(text(0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(38 + 24);
    expect(text(8, 4)).toBe('WAVE');
    expect(text(12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(18);
    expect(view.getUint16(20, true)).toBe(3);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(48000 * 8);
    expect(view.getUint16(32, true)).toBe(8);
    expect(view.getUint16(34, true)).toBe(32);
    expect(view.getUint16(36, true)).toBe(0);
    expect(text(38, 4)).toBe('data');
    expect(view.getUint32(42, true)).toBe(24);
    expect(view.byteLength).toBe(46 + 24);
  });

  it('interleaves channels and keeps samples above full scale', () => {
    [0, 0, 0.5, -0.5, 1.25, -1.25].forEach((sample, i) => {
      expect(view.getFloat32(46 + i * 4, true)).toBe(sample);
    });
  });

  it('rejects channels of different lengths', () => {
    expect(() => encodeWavFloat32([new Float32Array(2), new Float32Array(3)], 48000)).toThrow(
      'channels differ in length',
    );
  });
});
