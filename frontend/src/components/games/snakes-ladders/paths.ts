import type { Segment } from './types';

/**
 * Build explicit walk/sliding segments for a pawn's move on a diceResult.
 * Walks from `from` to the pre-snake/pre-ladder landing tile (handling bounce
 * back past tile 99 when `diceValue` overshoots), then adds a sliding segment
 * for any snake bite or ladder climb.
 */
export function buildSegments(
  from: number,
  to: number,
  snakeHit: [number, number] | null,
  ladderHit: [number, number] | null,
  diceValue?: number,
): Segment[] {
  const segs: Segment[] = [];

  // Pre-snake/pre-ladder landing tile: server's `to` is post-snake/ladder.
  const walkTarget = snakeHit ? snakeHit[0] : ladderHit ? ladderHit[0] : to;

  if (typeof diceValue === 'number' && diceValue > 0 && from + diceValue > 99) {
    // Overshoot bounce: step up to 99, then step back down to walkTarget.
    const tiles: number[] = [];
    for (let t = from + 1; t <= 99; t++) tiles.push(t);
    for (let t = 98; t >= walkTarget; t--) tiles.push(t);
    if (tiles.length > 0) segs.push({ kind: 'walk', tiles });
  } else {
    const hopDir = Math.sign(walkTarget - from) || 1;
    const hopLen = Math.abs(walkTarget - from);
    if (hopLen > 0) {
      const tiles: number[] = [];
      for (let i = 1; i <= hopLen; i++) tiles.push(from + hopDir * i);
      segs.push({ kind: 'walk', tiles });
    }
  }

  if (snakeHit) {
    const [head, tail] = snakeHit;
    const slideDir = Math.sign(tail - head) || -1;
    const slideLen = Math.abs(tail - head);
    if (slideLen > 0) {
      const tiles: number[] = [];
      for (let i = 1; i <= slideLen; i++) tiles.push(head + slideDir * i);
      segs.push({ kind: 'sliding', tiles });
    }
  } else if (ladderHit) {
    const [bottom, top] = ladderHit;
    const slideDir = Math.sign(top - bottom) || 1;
    const slideLen = Math.abs(top - bottom);
    if (slideLen > 0) {
      const tiles: number[] = [];
      for (let i = 1; i <= slideLen; i++) tiles.push(bottom + slideDir * i);
      segs.push({ kind: 'sliding', tiles });
    }
  }

  return segs;
}
