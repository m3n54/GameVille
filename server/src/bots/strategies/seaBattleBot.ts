import type { SeaBattlePlayerView } from '../../types';
import type { BotStrategy } from '../types';

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < 10 && c >= 0 && c < 10;
}

function pickRandom<T>(items: readonly T[]): T | null {
  if (items.length === 0) return null;
  return items[Math.floor(Math.random() * items.length)] ?? null;
}

export const seaBattleBot: BotStrategy<SeaBattlePlayerView> = {
  gameType: 'sea-battle',
  decideAction(view, botId) {
    if (!view || view.winner !== null) return null;

    if (view.phase === 'setup') {
      if (botId !== view.player1Id && botId !== view.player2Id) return null;
      return view.myShips.length === 0 ? { type: 'autoPlace' } : null;
    }

    if (view.phase !== 'playing' || view.currentTurn !== botId) return null;

    const grid = view.enemyGrid;
    const hits: [number, number][] = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        if (grid[r]?.[c] === 'H') hits.push([r, c]);
      }
    }

    // 1. Target Mode — Line Extension for >=2 adjacent inline hits
    const lineTargets: [number, number][] = [];
    const seenLine = new Set<string>();
    const addLineTarget = (r: number, c: number) => {
      if (!inBounds(r, c) || grid[r]?.[c] !== ' ') return;
      const key = `${r},${c}`;
      if (!seenLine.has(key)) {
        seenLine.add(key);
        lineTargets.push([r, c]);
      }
    };

    for (const [r, c] of hits) {
      if (inBounds(r, c + 1) && grid[r]?.[c + 1] === 'H') {
        addLineTarget(r, c - 1);
        let cc = c + 2;
        while (inBounds(r, cc) && grid[r]?.[cc] === 'H') cc++;
        addLineTarget(r, cc);
      }
      if (inBounds(r + 1, c) && grid[r + 1]?.[c] === 'H') {
        addLineTarget(r - 1, c);
        let rr = r + 2;
        while (inBounds(rr, c) && grid[rr]?.[c] === 'H') rr++;
        addLineTarget(rr, c);
      }
    }

    const linePick = pickRandom(lineTargets);
    if (linePick) {
      return { type: 'fire', payload: { row: linePick[0], col: linePick[1] } };
    }

    // 2. Target Mode — Orthogonal neighbors around any hit
    const orthoTargets: [number, number][] = [];
    const seenOrtho = new Set<string>();
    const dirs: readonly [number, number][] = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const [r, c] of hits) {
      for (const [dr, dc] of dirs) {
        const nr = r + dr;
        const nc = c + dc;
        const key = `${nr},${nc}`;
        if (inBounds(nr, nc) && grid[nr]?.[nc] === ' ' && !seenOrtho.has(key)) {
          seenOrtho.add(key);
          orthoTargets.push([nr, nc]);
        }
      }
    }

    const orthoPick = pickRandom(orthoTargets);
    if (orthoPick) {
      return { type: 'fire', payload: { row: orthoPick[0], col: orthoPick[1] } };
    }

    // 3. Hunt Mode — Checkerboard parity first, then remaining empty cells
    const parityCells: [number, number][] = [];
    const otherCells: [number, number][] = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        if (grid[r]?.[c] === ' ') {
          if ((r + c) % 2 === 0) parityCells.push([r, c]);
          else otherCells.push([r, c]);
        }
      }
    }

    const huntPick = pickRandom(parityCells) ?? pickRandom(otherCells);
    if (!huntPick) return null;
    return { type: 'fire', payload: { row: huntPick[0], col: huntPick[1] } };
  },
};
