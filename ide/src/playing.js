// What plays now, once per animation frame, from each track's pattern in the playing code: the events
// sounding at the heard position (code highlight) and the onsets since the last frame (meters). Pure.
import { soloed, trackPatterns } from './live.js';

// Whether a track is heard: not muted, not silenced by a solo in the code (an S label, core/repl.mjs:257)
// or by the panel's solo (never saved).
export function audible(track, model) {
  if (!track || track.muted) return false;
  if (model.tracks.some((t) => t.codeSolo) && !track.codeSolo) return false;
  return soloed.size === 0 || soloed.has(track.name);
}

// For each track: the events sounding at `heard` and those that started after `previous` (null on the first
// frame). `patterns` maps track names to patterns (the playing code's, by default).
export function nowPlaying(heard, previous, patterns = trackPatterns()) {
  const from = Math.min(previous ?? heard, heard);
  const out = new Map();
  for (const [name, pattern] of patterns) {
    const active = [];
    const onsets = [];
    for (const hap of pattern.queryArc(from, heard + 1e-6)) {
      if (!hap.whole) continue;
      const begin = hap.whole.begin.valueOf();
      if (begin <= heard && heard < hap.whole.end.valueOf()) active.push(hap);
      if (previous !== null && hap.hasOnset() && begin > from && begin <= heard) onsets.push(hap);
    }
    out.set(name, { active, onsets });
  }
  return out;
}

// The 16 lane cells of one bar of a track's pattern: 2 where a note starts, 1 where it is held (mock laneHTML).
export function laneCells(pattern, bar) {
  const cells = Array(16).fill(0);
  if (!pattern) return cells;
  for (const hap of pattern.queryArc(bar, bar + 1)) {
    if (!hap.whole || !hap.hasOnset()) continue;
    const a = Math.floor((hap.whole.begin.valueOf() - bar) * 16 + 1e-6);
    const b = Math.max(a + 1, Math.ceil((hap.whole.end.valueOf() - bar) * 16 - 1e-6));
    if (a < 16) cells[a] = 2;
    for (let k = a + 1; k < b && k < 16; k++) cells[k] = Math.max(cells[k], 1);
  }
  return cells;
}

// Editor ranges of the mini-notation sounding now, in each track's colour; tracks that are not heard stay
// dark. `toEditor` maps a position in the evaluated code to the editor (Applied.toEditor).
export function activeRanges(playing, model, toEditor) {
  const ranges = [];
  for (const [name, { active }] of playing ?? []) {
    const track = model.tracks.find((t) => t.name === name);
    if (!audible(track, model)) continue;
    for (const hap of active) {
      for (const { start, end } of hap.context.locations ?? []) {
        ranges.push({ from: toEditor(start, 1), to: toEditor(end, -1), color: track.color });
      }
    }
  }
  return ranges;
}

// The track of the playing code that a typed track is: its line, followed through what is typed since the code
// was applied (`mapPos`: playing code -> editor). Typed renames and `_` change the row, not what is heard.
export function playingTrack(typed, playingModel, mapPos) {
  return playingModel.tracks.find((p) => {
    const at = mapPos(p.line.from, 1);
    return at >= typed.line.from && at <= typed.line.to;
  });
}

// A panel solo on a track that is no longer in the song would silence every track with no S lit to clear it.
// Judged against the code that is playing (solo filters by name there), never the typed text. True if any dropped.
export function dropOrphanSolos(playingModel) {
  let dropped = false;
  for (const name of soloed) {
    if (!playingModel.tracks.some((t) => t.name === name)) dropped = soloed.delete(name) || dropped;
  }
  return dropped;
}

// What plays, for the panel: the playing code's model and the playing track each typed row stands for.
export function playingView(playingModel, mapPos) {
  return { model: playingModel, trackOf: (typed) => typed && playingTrack(typed, playingModel, mapPos) };
}

// Whether a row's S is lit: its playing track is soloed in the panel or by an S label in the playing code.
export function soloLit(typed, view) {
  const p = view.trackOf(typed);
  return Boolean(p) && (p.codeSolo || soloed.has(p.name));
}

// What the frame loop does with a drawing error (or its absence): `previous` is the message already reported,
// `playback` the status line's current playback message. update: the status change to make, or null.
export function frameOutcome(previous, error, playback) {
  if (error) {
    const message = `display: ${error.message ?? error}`;
    return { message, update: message === previous ? null : { playback: message } };
  }
  return { message: null, update: previous && playback === previous ? { playback: null } : null };
}
