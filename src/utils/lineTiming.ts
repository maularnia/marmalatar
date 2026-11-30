import type { TSubtitleLine } from '@src/types';

type TTiming = { start_time: number; end_time: number };

/** How far a line's start and end may move without running into its neighbours, `gapMs` apart
 * from them. A neighbour the line already overlaps in time sets no limit: moving or resizing a line
 * must stay possible while it overlaps (a tempo issue the user may be fixing), instead of being
 * stuck or snapped to the far side of the neighbour. `timing` is the line's own, which may differ
 * from `lines[lineIndex]` (a drag measures from where it started). */
export function getNeighbourBounds(
  lines: TSubtitleLine[],
  lineIndex: number,
  timing: TTiming,
  gapMs: number,
  maxEnd: number = Number.POSITIVE_INFINITY
): { minStart: number; maxEnd: number } {
  const prev = lineIndex > 0 ? lines[lineIndex - 1] : undefined;
  const next = lines[lineIndex + 1];
  const overlapsPrev = prev !== undefined && prev.end_time > timing.start_time;
  const overlapsNext = next !== undefined && next.start_time < timing.end_time;
  return {
    minStart: prev && !overlapsPrev ? prev.end_time + gapMs : 0,
    maxEnd: next && !overlapsNext ? next.start_time - gapMs : maxEnd,
  };
}
