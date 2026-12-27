'use client';
import { memo, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';
import SnakeSVG from './SnakeSVG';
import LadderSVG from './LadderSVG';
import PawnSVG from './PawnSVG';
import { tileToVisualPos, tileCenter, GRID_SIZE, tileColor } from './boardUtils';
import { usePawnAnim } from './usePawnAnim';
import type { Segment } from './types';

interface PlayerState {
  id: string;
  position: number;
  color: string;
  /** Tagged traversal segments (walk vs sliding). The container synthesizes
   *  these on every diceResult so the pawn can visit every intermediate tile
   *  (walk step-by-step + slide continuous). Wired through usePawnAnim. */
  segments?: Segment[];
  /** Monotonic per-roll nonce so same-tile bounces animate and stale segments never replay. */
  segmentNonce?: number;
}
interface Props {
  players: PlayerState[];
  snakes: [number, number][];
  ladders: [number, number][];
  glowTile?: { tile: number; kind: 'snake' | 'ladder' } | null;
  /** Fired by usePawnAnim once a player's segment animation settles. */
  onComplete?: (playerId: string, segmentNonce?: number) => void;
  /** Per-tile callback fired by usePawnAnim for each hop boundary. Container
   *  uses this to dispatch the per-hop SFX (existing 'hop' kind). */
  onTileEnter?: (playerId: string, tile: number, kind: 'walk' | 'sliding') => void;
}

const STACK_OFFSET_STEP_PX = 6;
const PAWN_SIZE_PX = 30;

function buildSpecialTileSet(
  snakes: [number, number][],
  ladders: [number, number][],
): Set<number> {
  const s = new Set<number>();
  snakes.forEach(([a, b]) => {
    s.add(a);
    s.add(b);
  });
  ladders.forEach(([a, b]) => {
    s.add(a);
    s.add(b);
  });
  return s;
}

function PawnLayer({
  p,
  onComplete,
  onTileEnter,
}: {
  p: PlayerState;
  onComplete?: (playerId: string, segmentNonce?: number) => void;
  onTileEnter?: (playerId: string, tile: number, kind: 'walk' | 'sliding') => void;
}) {
  const handleComplete = useCallback(() => {
    onComplete?.(p.id, p.segmentNonce);
  }, [onComplete, p.id, p.segmentNonce]);
  const handleEnter = useCallback(
    (tile: number, kind: 'walk' | 'sliding') => {
      onTileEnter?.(p.id, tile, kind);
    },
    [onTileEnter, p.id],
  );
  const display = usePawnAnim(p.position, p.segments, handleComplete, handleEnter, p.segmentNonce);
  const { row, col } = tileToVisualPos(display.tile);
  // Multi-pawn per tile: deterministic 2D diagonal slot via charCode mod. Socket.IO
  // ids are A-Za-z0-9_- — `parseInt(., 16)` was NaN ~70% of the time, breaking
  // CSS. charCodeAt always returns a number; mod 4 caps the visible offset.
  // slot 0 = center, 1 = NE, 2 = SE, 3 = SW (3rd player goes to opposite of 2nd for visual spread).
  const slot = (p.id.charCodeAt(p.id.length - 1) || 0) % 4;
  const stackDx = slot === 0 ? 0 : slot === 1 ? 1 : slot === 2 ? 1 : -1;
  const stackDy = slot === 0 ? 0 : slot === 1 ? -1 : slot === 2 ? 1 : 1;
  const stackOffsetX = stackDx * STACK_OFFSET_STEP_PX;
  const stackOffsetY = stackDy * STACK_OFFSET_STEP_PX;
  return (
    <div
      className="absolute"
      style={{
        left: `calc(${(col + 0.5) / GRID_SIZE * 100}% + ${4 + stackOffsetX}px)`,
        top: `calc(${(row + 0.5) / GRID_SIZE * 100}% + ${stackOffsetY}px)`,
        transform: 'translate(-50%, -50%)',
        transition:
          display.phase === 'sliding'
            ? 'left 0.25s linear, top 0.25s linear'
            : display.phase === 'walking'
              ? 'left 0.32s cubic-bezier(0.34, 1.25, 0.64, 1), top 0.32s cubic-bezier(0.34, 1.25, 0.64, 1)'
              : 'none',
        zIndex: 20,
      }}
    >
      <PawnSVG color={p.color} phase={display.phase} size={PAWN_SIZE_PX} />
    </div>
  );
}

function Board2D({
  players,
  snakes,
  ladders,
  glowTile = null,
  onComplete,
  onTileEnter,
}: Props) {
  const specialTiles = useMemo(
    () => buildSpecialTileSet(snakes, ladders),
    [snakes, ladders],
  );

  const tileGrid = useMemo(
    () =>
      Array.from({ length: 100 }, (_, cellIdx) => {
        const visualRow = Math.floor(cellIdx / GRID_SIZE);
        const visualCol = cellIdx % GRID_SIZE;
        const tileIdx = visualRow % 2 === 1
          ? visualRow * GRID_SIZE + (GRID_SIZE - 1 - visualCol)
          : visualRow * GRID_SIZE + visualCol;
        const isSpecial = specialTiles.has(tileIdx);
        const color = isSpecial ? '#FFE9A8' : tileColor(tileIdx);
        return (
          <div
            key={tileIdx}
            className="relative rounded-sm flex items-center justify-center text-[9px] font-bold text-cute-muted"
            style={{ background: color }}
          >
            {tileIdx + 1}
          </div>
        );
      }),
    [specialTiles],
  );

  // Z-stack contract (T5 + R3):
  // z=0..4: free for future background layers
  // z=10: tile grid (numbers visible)
  // z=15: SVG overlay (snakes/ladders/glow) — above tile numbers, below pawns
  // z=20: pawns
  // z=30+: free for future foreground layers (e.g. tooltips)
  return (
    <div
      className="relative w-full max-w-[420px] mx-auto bg-white rounded-cute shadow-soft overflow-hidden"
      style={{ aspectRatio: '1 / 1' }}
    >
      {/* Tile grid */}
      <div
        className="absolute inset-0 grid"
        style={{
          gridTemplateColumns: `repeat(${GRID_SIZE}, 1fr)`,
          gridTemplateRows: `repeat(${GRID_SIZE}, 1fr)`,
          gap: '2px',
          padding: '2px',
          zIndex: 10,
        }}
      >
        {tileGrid}
      </div>
      {/* SVG overlay — snakes & ladders */}
      <svg
        className="absolute inset-0 pointer-events-none"
        viewBox={`0 0 ${GRID_SIZE} ${GRID_SIZE}`}
        preserveAspectRatio="none"
        style={{ zIndex: 15 }}
      >
        {snakes.map(([head, tail], i) => (
          <SnakeSVG key={`s-${i}`} headTile={head} tailTile={tail} />
        ))}
        {ladders.map(([bot, top], i) => (
          <LadderSVG key={`l-${i}`} bottomTile={bot} topTile={top} />
        ))}
        {/* Glow on snake bite / ladder climb — driven by container (Task 8) */}
        {glowTile && (
          <motion.circle
            key={`g-${glowTile.tile}-${glowTile.kind}`}
            cx={tileCenter(glowTile.tile).x}
            cy={tileCenter(glowTile.tile).y}
            r="0.5"
            fill={glowTile.kind === 'snake' ? '#FF6B6B' : '#FFE66D'}
            initial={{ opacity: 0.6, scale: 0.5 }}
            animate={{ opacity: 0, scale: 2.2 }}
            transition={{ duration: 0.8, ease: 'easeOut' }}
          />
        )}
      </svg>
      {/* Pawns */}
      {players.map((p) => (
        <PawnLayer
          key={p.id}
          p={p}
          onComplete={onComplete}
          onTileEnter={onTileEnter}
        />
      ))}
    </div>
  );
}

export default memo(Board2D);
