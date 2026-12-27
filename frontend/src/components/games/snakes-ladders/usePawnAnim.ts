import { useCallback, useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import type { Segment } from './types';

type Phase = 'idle' | 'walking' | 'sliding';

// LD-1: step pacing — each hop updates discrete tile state once per step
// (letting CSS transitions animate smoothly without 60fps React re-renders).
const HOP_STEP_MS = 380;
const SLIDE_MS_PER_TILE = 260;
export const SLIDE_MAX_MS = 3200;

interface Display { tile: number; phase: Phase; }
interface AnimState {
  path: number[];
  phase: Phase;
  segments?: Segment[];
}

export type TileEnterKind = 'walk' | 'sliding';

export function usePawnAnim(
  position: number,
  segments?: Segment[],
  onComplete?: () => void,
  onTileEnter?: (tile: number, kind: TileEnterKind) => void,
  segmentNonce?: number,
) {
  const reduced = useReducedMotion();

  const [anim, setAnim] = useState<AnimState>({ path: [position], phase: 'idle' });
  const [display, setDisplay] = useState<Display>({ tile: position, phase: 'idle' });

  const onCompleteRef = useRef(onComplete);
  const onTileEnterRef = useRef(onTileEnter);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);
  useEffect(() => {
    onTileEnterRef.current = onTileEnter;
  }, [onTileEnter]);
  const animRef = useRef<AnimState>({ path: [position], phase: 'idle' });
  const lastAppliedNonceRef = useRef<number | undefined>(undefined);

  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const genRef = useRef(0);

  const cancelRaf = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const hasNewNonce =
      segmentNonce !== undefined && segmentNonce !== lastAppliedNonceRef.current;
    const lastTile = animRef.current.path[animRef.current.path.length - 1] ?? position;

    // P2-6: ignore unchanged positions unless a brand-new segmentNonce arrived
    // (which handles same-tile bounces/snakes cleanly without replaying stale segments).
    if (!hasNewNonce && lastTile === position) return;

    const from = animRef.current.phase === 'idle' ? lastTile : animRef.current.path[0] ?? lastTile;
    const useExplicitSegments =
      Boolean(segments && segments.length > 0) &&
      (segmentNonce === undefined || hasNewNonce);

    if (hasNewNonce) {
      lastAppliedNonceRef.current = segmentNonce;
    }

    let nextPath: number[];
    let phase: Phase;
    let nextSegments: Segment[] | undefined;
    if (useExplicitSegments && segments) {
      nextPath = [];
      for (const seg of segments) {
        for (const t of seg.tiles) nextPath.push(t);
      }
      if (nextPath.length === 0) {
        nextPath = [position];
        phase = 'idle';
      } else {
        const lastSeg = segments[segments.length - 1]!;
        phase = lastSeg.kind === 'sliding' ? 'sliding' : 'walking';
      }
      nextSegments = segments;
    } else {
      const dir = Math.sign(position - from) || 1;
      const steps = Math.abs(position - from);
      if (steps === 0) {
        nextPath = [position];
        phase = 'idle';
      } else {
        nextPath = Array.from({ length: steps }, (_, i) => from + dir * (i + 1));
        phase = steps > 6 ? 'sliding' : 'walking';
      }
      nextSegments = undefined;
    }
    const nextAnim: AnimState = { path: nextPath, phase, segments: nextSegments };
    animRef.current = nextAnim;
    setAnim(nextAnim);
  }, [position, segments, segmentNonce]);

  useEffect(() => {
    animRef.current = anim;
    if (anim.phase === 'idle') return;
    if (reduced) {
      const t = anim.path[anim.path.length - 1] ?? 0;
      setDisplay({ tile: t, phase: 'idle' });
      setAnim({ path: [t], phase: 'idle' });
      onCompleteRef.current?.();
      return;
    }

    const myGen = ++genRef.current;
    const lastTile = anim.path[anim.path.length - 1] ?? 0;
    const segs: Segment[] =
      anim.segments && anim.segments.length > 0
        ? anim.segments
        : [
            {
              kind: anim.phase === 'walking' ? 'walk' : 'sliding',
              tiles: anim.path,
            },
          ];

    let segIdx = 0;
    let cancelled = false;

    const settle = () => {
      setDisplay({ tile: lastTile, phase: 'idle' });
      setAnim({ path: [lastTile], phase: 'idle' });
      onCompleteRef.current?.();
    };

    // P1-7: discrete step scheduling — updates React state once per tile hop
    // instead of 60fps fractional floats discarded by Math.floor.
    const playWalkSegment = (tiles: number[], done: () => void) => {
      if (cancelled || tiles.length === 0) return done();
      let hopIdx = 0;
      const step = () => {
        if (cancelled || myGen !== genRef.current) return;
        if (hopIdx >= tiles.length) return done();
        const toTile = tiles[hopIdx] ?? lastTile;
        onTileEnterRef.current?.(toTile, 'walk');
        setDisplay({ tile: toTile, phase: 'walking' });
        hopIdx += 1;
        timerRef.current = setTimeout(step, HOP_STEP_MS);
      };
      step();
    };

    // P1-7: only call setDisplay when stepIdx actually advances (eliminating
    // ~98% of wasted 60fps RAF re-renders during snake/ladder slides).
    const playSlideSegment = (tiles: number[], done: () => void) => {
      if (cancelled || tiles.length === 0) return done();
      const firstTile = tiles[0] ?? 0;
      const finalTile = tiles[tiles.length - 1] ?? firstTile;
      const stepsTotal = tiles.length;
      if (stepsTotal <= 1) {
        onTileEnterRef.current?.(finalTile, 'sliding');
        setDisplay({ tile: finalTile, phase: 'sliding' });
        return done();
      }
      const totalMs = Math.min(SLIDE_MAX_MS, stepsTotal * SLIDE_MS_PER_TILE);
      const start = performance.now();
      let lastReportedIdx = -1;
      const tick = (now: number) => {
        if (cancelled || myGen !== genRef.current) return;
        const t = Math.min(1, (now - start) / totalMs);
        const stepIdx = Math.min(stepsTotal - 1, Math.floor(stepsTotal * t));
        if (stepIdx !== lastReportedIdx) {
          const tile = tiles[stepIdx] ?? finalTile;
          onTileEnterRef.current?.(tile, 'sliding');
          setDisplay({ tile, phase: 'sliding' });
          lastReportedIdx = stepIdx;
        }
        if (t < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          rafRef.current = null;
          setDisplay({ tile: finalTile, phase: 'sliding' });
          done();
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    const playNextSegment = () => {
      if (cancelled || myGen !== genRef.current) return;
      if (segIdx >= segs.length) {
        settle();
        return;
      }
      const seg = segs[segIdx]!;
      segIdx += 1;
      if (seg.kind === 'walk') {
        playWalkSegment(seg.tiles, playNextSegment);
      } else {
        playSlideSegment(seg.tiles, playNextSegment);
      }
    };

    playNextSegment();

    return () => {
      cancelled = true;
      clearTimer();
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const currentGen = genRef.current;
      if (myGen === currentGen) cancelRaf();
    };
  }, [anim, reduced, cancelRaf, clearTimer]);

  return display;
}
