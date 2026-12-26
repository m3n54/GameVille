import type { MinesweeperView } from '../../types';
import type { BotStrategy } from '../types';

function neighbors(rows: number, cols: number, r: number, c: number): [number, number][] {
  const out: [number, number][] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out.push([nr, nc]);
    }
  }
  return out;
}

export const minesweeperBot: BotStrategy<MinesweeperView> = {
  gameType: 'minesweeper',
  decideAction(view, botId) {
    if (!view || view.phase !== 'playing' || view.winner !== null) return null;
    if (view.playerOrder[view.currentTurn] !== botId) return null;
    if (view.cells.length === 0) return null;

    const { rows, cols, cells } = view;
    let hasRevealed = false;
    const allHidden: [number, number][] = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = cells[r]?.[c];
        if (!cell) continue;
        if (cell.state === 'revealed') hasRevealed = true;
        else if (cell.state === 'hidden') allHidden.push([r, c]);
      }
    }

    if (allHidden.length === 0) return null;

    // First click on an unrevealed board: open near center (3x3 safe zone).
    if (!hasRevealed) {
      const centerRow = Math.floor(rows / 2);
      const centerCol = Math.floor(cols / 2);
      if (cells[centerRow]?.[centerCol]?.state === 'hidden') {
        return { type: 'reveal', payload: { row: centerRow, col: centerCol } };
      }
      const [r, c] = allHidden[0]!;
      return { type: 'reveal', payload: { row: r, col: c } };
    }

    // Single-cell constraint solver + per-hidden-cell risk map
    const safeReveals: [number, number][] = [];
    const safeKeys = new Set<string>();
    const bombFlags: [number, number][] = [];
    const bombKeys = new Set<string>();
    const riskByKey = new Map<string, number>();

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = cells[r]?.[c];
        if (!cell || cell.state !== 'revealed' || cell.adjacent <= 0) continue;

        const hiddenN: [number, number][] = [];
        let flaggedCount = 0;
        for (const [nr, nc] of neighbors(rows, cols, r, c)) {
          const nb = cells[nr]?.[nc];
          if (!nb) continue;
          if (nb.state === 'flagged') flaggedCount++;
          else if (nb.state === 'hidden') hiddenN.push([nr, nc]);
        }

        if (hiddenN.length === 0) continue;

        if (flaggedCount === cell.adjacent) {
          for (const [nr, nc] of hiddenN) {
            const key = `${nr},${nc}`;
            if (!safeKeys.has(key)) {
              safeKeys.add(key);
              safeReveals.push([nr, nc]);
            }
          }
        } else if (flaggedCount + hiddenN.length === cell.adjacent) {
          for (const [nr, nc] of hiddenN) {
            const key = `${nr},${nc}`;
            if (!bombKeys.has(key)) {
              bombKeys.add(key);
              bombFlags.push([nr, nc]);
            }
          }
        } else {
          const remainingBombs = Math.max(0, cell.adjacent - flaggedCount);
          const localRisk = remainingBombs / hiddenN.length;
          for (const [nr, nc] of hiddenN) {
            const key = `${nr},${nc}`;
            const prev = riskByKey.get(key) ?? 0;
            if (localRisk > prev) riskByKey.set(key, localRisk);
          }
        }
      }
    }

    // 1. Guaranteed safe reveal
    if (safeReveals.length > 0) {
      const [row, col] = safeReveals[0]!;
      return { type: 'reveal', payload: { row, col } };
    }

    // 2. In tantangan chainActive, pass safely instead of guessing
    if (view.mode === 'tantangan' && view.chainActive) {
      return { type: 'pass' };
    }

    // 3. Guaranteed bomb flag
    if (bombFlags.length > 0) {
      const [row, col] = bombFlags[0]!;
      return { type: 'toggleFlag', payload: { row, col } };
    }

    // 4. Fallback: reveal hidden cell with lowest estimated risk
    const remainingBombsGlobal = Math.max(0, view.bombCount - view.flagsUsed);
    const baseRisk = remainingBombsGlobal / Math.max(1, allHidden.length);
    let bestCell = allHidden[0]!;
    let bestRisk = Infinity;
    for (const [r, c] of allHidden) {
      const risk = riskByKey.get(`${r},${c}`) ?? baseRisk;
      if (risk < bestRisk) {
        bestRisk = risk;
        bestCell = [r, c];
      }
    }
    return { type: 'reveal', payload: { row: bestCell[0], col: bestCell[1] } };
  },
};
