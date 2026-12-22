import { describe, expect, it, vi } from 'vitest';
import { notesToMini } from '../src/grid.js';
import { atBar, barLine, createRecorder, recPress, recStarted, recStopped } from '../src/record.js';

describe('the recorder', () => {
  it('snaps notes to 1/16 over whole bars', () => {
    const rec = createRecorder();
    rec.start(4);
    rec.noteOn(36, 4.01); // just after the bar line: step 0
    rec.noteOff(36, 4.24); // ~4 steps
    rec.noteOn(39, 4.5 - 0.02); // step 8
    rec.noteOff(39, 4.62); // 2 steps
    const { notes, bars } = rec.stop(6);
    expect(bars).toBe(2);
    expect(notes).toEqual([
      { step: 0, length: 4, midi: 36 },
      { step: 8, length: 2, midi: 39 },
    ]);
    expect(notesToMini(notes, bars)).toBe('<[c2 _ ~ ~ eb2 ~ ~ ~] ~>');
  });

  it('keeps a note held across a bar line, and one held at the end ends there', () => {
    const rec = createRecorder();
    rec.start(0);
    rec.noteOn(36, 0.75);
    rec.noteOff(36, 1.25); // 8 steps across the bar line
    rec.noteOn(43, 1.5); // still held at the end
    const { notes, bars } = rec.stop(2);
    expect(notes).toEqual([
      { step: 12, length: 8, midi: 36 },
      { step: 24, length: 8, midi: 43 },
    ]);
    expect(notesToMini(notes, bars)).toBe('[~ ~ ~ c2 _ ~ g2 _]/2');
  });

  it('wraps a note played just before the end bar line to the first step', () => {
    const rec = createRecorder();
    rec.start(0);
    rec.noteOn(36, 1.99); // rounds to step 16 of a 1-bar take: the loop's first step
    rec.noteOff(36, 2.1);
    expect(rec.stop(1).notes[0]).toMatchObject({ step: 0, midi: 36 });
  });

  it('turns a take started on an odd bar so it lines up with the loop', () => {
    const rec = createRecorder();
    rec.start(5); // bar 6 of the song; the 2-bar loop plays its second bar there
    rec.noteOn(36, 5.0);
    rec.noteOff(36, 5.25);
    const { notes, bars } = rec.stop(7);
    expect(bars).toBe(2);
    expect(notes[0]).toMatchObject({ step: 16, midi: 36 }); // in the loop's second bar, as heard
  });

  it('ignores notes outside a take and keeps a short tap one step long', () => {
    const rec = createRecorder();
    rec.noteOn(60, 0.1);
    rec.noteOff(60, 0.2);
    rec.start(0);
    rec.noteOn(60, 0.5);
    rec.noteOff(60, 0.5);
    expect(rec.stop(1)).toEqual({ notes: [{ step: 8, length: 1, midi: 60 }], bars: 1 });
    expect(rec.recording).toBe(false);
  });
});

describe('REC timing', () => {
  it('arms when stopped and records from bar 1 when playback starts', () => {
    const armed = recPress({ mode: 'off' }, null, 'bass');
    expect(armed).toEqual({ mode: 'armed', target: 'bass' });
    expect(recStarted(armed)).toEqual({ mode: 'recording', start: 0, target: 'bass' });
    expect(recPress(armed, null)).toEqual({ mode: 'off' });
  });

  it('starts at the next bar line while playing, or at the one just passed after a late press', () => {
    expect(recPress({ mode: 'off' }, 4.4, 'bass')).toEqual({ mode: 'recording', start: 5, target: 'bass' });
    expect(recPress({ mode: 'off' }, 4.03, 'bass')).toMatchObject({ start: 4 });
  });

  it('stops at a bar line, never adding an empty bar after a late press', () => {
    const rec = { mode: 'recording', start: 4, target: 'bass' };
    expect(recPress(rec, 5.5)).toEqual({ ...rec, mode: 'stopping', stop: 6 });
    expect(recPress(rec, 6.02)).toMatchObject({ stop: 6 }); // just after the line: that line
    expect(recPress(rec, 4.2)).toMatchObject({ stop: 5 }); // at least one bar
    expect(recPress({ ...rec, mode: 'stopping', stop: 6 }, 6.5)).toMatchObject({ stop: 6 });
  });

  it('finishes a take when playback stops', () => {
    expect(recStopped({ mode: 'recording', start: 2, target: 'bass' }, 3.4)).toEqual({ mode: 'finish', start: 2, stop: 4, target: 'bass' });
    expect(recStopped({ mode: 'stopping', start: 2, stop: 4 }, 3.9)).toMatchObject({ mode: 'finish', stop: 4 });
    expect(recStopped({ mode: 'armed', target: 'bass' }, 0)).toEqual({ mode: 'armed', target: 'bass' });
    expect(barLine(7.01)).toBe(7);
    expect(barLine(7.2)).toBe(8);
  });
});

it('waits for the audio clock if the wall timer fires early', () => {
  vi.useFakeTimers();
  try {
    let heard = -.01;
    const reached = vi.fn();
    const cancel = atBar(0, () => heard, () => .5, reached);
    vi.advanceTimersByTime(20);
    expect(reached).not.toHaveBeenCalled();
    heard = .001;
    vi.advanceTimersByTime(20);
    expect(reached).toHaveBeenCalledTimes(1);
    cancel();
  } finally {
    vi.useRealTimers();
  }
});
