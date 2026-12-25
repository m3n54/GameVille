'use client';

import { memo } from 'react';

interface GridProps {
  grid: string[][];
  isOwn: boolean;
  showShips: boolean;
  onCellClick?: (row: number, col: number) => void;
  lastShot?: { row: number; col: number } | null;
  disabled?: boolean;
}

const COLUMN_LABELS = 'ABCDEFGHIJ'.split('');

function Grid({ grid, isOwn, showShips, onCellClick, lastShot, disabled }: GridProps) {
  const cellClasses = (val: string, r: number, c: number) => {
    const base = val === 'S' && showShips
      ? 'bg-accent'
      : val === 'H'
        ? 'bg-red-400'
        : val === 'M'
          ? 'bg-gray-200'
          : 'bg-white hover:bg-pink-50';
    const ring = lastShot?.row === r && lastShot?.col === c ? ' ring-2 ring-inset ring-primary' : '';
    return `${base}${ring}`;
  };

  const cellIcon = (val: string) => {
    if (val === 'H') return '🔥';
    if (val === 'M') return '💨';
    if (val === 'S' && showShips) return '🚢';
    return '';
  };

  return (
    <div className="inline-block border-2 border-gray-200 rounded-cute overflow-hidden">
      {/* Column headers */}
      <div className="flex">
        <div className="w-8 h-8 flex items-center justify-center text-xs font-bold text-cute-muted" />
        {COLUMN_LABELS.map((l, i) => (
          <div
            key={i}
            className="w-8 h-8 flex items-center justify-center text-xs font-bold text-cute-muted"
          >
            {l}
          </div>
        ))}
      </div>
      {grid.map((row, r) => (
        <div key={r} className="flex">
          <div className="w-8 h-8 flex items-center justify-center text-xs font-bold text-cute-muted">
            {r + 1}
          </div>
          {row.map((cell, c) => (
            <button
              key={c}
              onClick={() => onCellClick?.(r, c)}
              disabled={disabled || (!isOwn && (cell === 'H' || cell === 'M'))}
              className={`w-8 h-8 border border-gray-100 flex items-center justify-center text-xs transition-all
                ${cellClasses(cell, r, c)}
                ${disabled || !onCellClick ? '' : 'cursor-pointer hover:scale-110'}
                ${!disabled && onCellClick ? 'hover:shadow-soft' : ''}
              `}
            >
              {cellIcon(cell)}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export default memo(Grid);
