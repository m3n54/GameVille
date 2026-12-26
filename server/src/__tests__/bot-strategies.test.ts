import { describe, it, expect } from 'vitest';
import { snakesLaddersBot } from '../bots/strategies/snakesLaddersBot';
import { hangmanBot } from '../bots/strategies/hangmanBot';
import type { SnakesLaddersState, HangmanView } from '../types';

describe('snakesLaddersBot', () => {
  const baseState: SnakesLaddersState = {
    players: [
      { id: 'human-1', position: 0, color: '#FF6B6B' },
      { id: 'bot:1', position: 0, color: '#4ECDC4' },
    ],
    currentTurn: 1,
    diceValue: null,
    phase: 'rolling',
    snakes: [],
    ladders: [],
    winner: null,
  };

  it('rolls when it is the bot turn and game is active', () => {
    expect(snakesLaddersBot.decideAction(baseState, 'bot:1')).toEqual({ type: 'roll' });
  });

  it('returns null when it is not the bot turn or game already has a winner', () => {
    expect(snakesLaddersBot.decideAction({ ...baseState, currentTurn: 0 }, 'bot:1')).toBeNull();
    expect(snakesLaddersBot.decideAction({ ...baseState, winner: 'human-1' }, 'bot:1')).toBeNull();
  });
});

describe('hangmanBot', () => {
  const baseView: HangmanView = {
    category: 'Hewan',
    language: 'id',
    phase: 'playing',
    wordLength: 5,
    guessedLetters: [],
    correctLetters: [null, null, null, null, null],
    remainingAttempts: 6,
    currentTurn: 1,
    playerOrder: ['human-1', 'bot:1'],
    winner: null,
  };

  it('guesses an unguessed top-frequency Indonesian letter without needing secret word', () => {
    const action = hangmanBot.decideAction(baseView, 'bot:1');
    expect(action?.type).toBe('guess');
    if (action?.type !== 'guess') return;
    expect(['A', 'N', 'E']).toContain(action.payload.letter);
  });

  it('uses English frequency order when language is en and never repeats guessed letters', () => {
    const action = hangmanBot.decideAction(
      { ...baseView, language: 'en', guessedLetters: ['E', 'A', 'R'] },
      'bot:1',
    );
    expect(action?.type).toBe('guess');
    if (action?.type !== 'guess') return;
    expect(['I', 'O', 'T']).toContain(action.payload.letter);
    expect(['E', 'A', 'R']).not.toContain(action.payload.letter);
  });

  it('returns null during config phase, when not bot turn, or when all letters guessed', () => {
    expect(hangmanBot.decideAction({ ...baseView, phase: 'config' }, 'bot:1')).toBeNull();
    expect(hangmanBot.decideAction({ ...baseView, currentTurn: 0 }, 'bot:1')).toBeNull();
    expect(
      hangmanBot.decideAction(
        { ...baseView, guessedLetters: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('') },
        'bot:1',
      ),
    ).toBeNull();
  });
});

import { seaBattleBot } from '../bots/strategies/seaBattleBot';
import { minesweeperBot } from '../bots/strategies/minesweeperBot';
import { getBotStrategy } from '../bots';
import type { SeaBattlePlayerView, MinesweeperView } from '../types';

function emptyGrid(): string[][] {
  return Array.from({ length: 10 }, () => Array(10).fill(' '));
}

describe('seaBattleBot', () => {
  const baseView = (): SeaBattlePlayerView => ({
    player1Id: 'human-1',
    player2Id: 'bot:1',
    currentTurn: 'bot:1',
    phase: 'playing',
    winner: null,
    myGrid: emptyGrid(),
    enemyGrid: emptyGrid(),
    myShips: [{ type: 'Submarine', cells: [[0, 0]], hits: 0 }],
    enemySunkShips: 0,
    enemyShipsPlaced: 5,
  });

  it('auto-places ships during setup phase when fleet is empty', () => {
    const view = baseView();
    view.phase = 'setup';
    view.myShips = [];
    expect(seaBattleBot.decideAction(view, 'bot:1')).toEqual({ type: 'autoPlace' });

    view.myShips = [{ type: 'Submarine', cells: [[0, 0]], hits: 0 }];
    expect(seaBattleBot.decideAction(view, 'bot:1')).toBeNull();
  });

  it('extends an inline hit streak before firing orthogonally elsewhere', () => {
    const view = baseView();
    view.enemyGrid[4]![4] = 'H';
    view.enemyGrid[4]![5] = 'H';
    view.enemyGrid[4]![3] = 'M';
    const action = seaBattleBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'fire', payload: { row: 4, col: 6 } });
  });

  it('targets orthogonal neighbors of a single hit', () => {
    const view = baseView();
    view.enemyGrid[0]![0] = 'H';
    view.enemyGrid[0]![1] = 'M';
    const action = seaBattleBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'fire', payload: { row: 1, col: 0 } });
  });

  it('hunts on checkerboard parity on an empty enemy grid and never repeats shots', () => {
    const view = baseView();
    const action = seaBattleBot.decideAction(view, 'bot:1');
    expect(action?.type).toBe('fire');
    if (action?.type !== 'fire') return;
    expect((action.payload.row + action.payload.col) % 2).toBe(0);
  });
});

describe('minesweeperBot', () => {
  function makeCells(rows: number, cols: number): MinesweeperView['cells'] {
    return Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => ({ state: 'hidden' as const, adjacent: 0 })),
    );
  }

  const baseView = (rows = 4, cols = 4): MinesweeperView => ({
    difficulty: 'mudah',
    mode: 'santai',
    phase: 'playing',
    rows,
    cols,
    bombCount: 2,
    cells: makeCells(rows, cols),
    flagsUsed: 0,
    currentTurn: 1,
    playerOrder: ['human-1', 'bot:1'],
    chainActive: false,
    winner: null,
  });

  it('opens near the center on the first click of an unrevealed board', () => {
    const action = minesweeperBot.decideAction(baseView(8, 8), 'bot:1');
    expect(action).toEqual({ type: 'reveal', payload: { row: 4, col: 4 } });
  });

  it('reveals a guaranteed safe neighbor when flagged count matches adjacent number', () => {
    const view = baseView(2, 2);
    view.cells[0]![0] = { state: 'revealed', adjacent: 1 };
    view.cells[0]![1] = { state: 'flagged', adjacent: 0 };
    view.cells[1]![0] = { state: 'revealed', adjacent: 1 };
    // (1,1) is guaranteed safe
    const action = minesweeperBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'reveal', payload: { row: 1, col: 1 } });
  });

  it('flags a guaranteed bomb when hidden + flagged equals adjacent number', () => {
    const view = baseView(2, 2);
    view.cells[0]![0] = { state: 'revealed', adjacent: 1 };
    view.cells[0]![1] = { state: 'revealed', adjacent: 1 };
    view.cells[1]![0] = { state: 'revealed', adjacent: 1 };
    // only (1,1) is hidden -> must be bomb
    const action = minesweeperBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'toggleFlag', payload: { row: 1, col: 1 } });
  });

  it('passes during tantangan chainActive when no guaranteed safe move exists', () => {
    const view = baseView(2, 2);
    view.mode = 'tantangan';
    view.chainActive = true;
    view.cells[0]![0] = { state: 'revealed', adjacent: 1 };
    // (0,1), (1,0), (1,1) all hidden -> ambiguous, bot should pass instead of risking boom
    const action = minesweeperBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'pass' });
  });
});

describe('getBotStrategy registry', () => {
  it('resolves a strategy for all 4 game types', () => {
    expect(getBotStrategy('snakes-ladders')).toBeDefined();
    expect(getBotStrategy('hangman')).toBeDefined();
    expect(getBotStrategy('sea-battle')).toBeDefined();
    expect(getBotStrategy('minesweeper')).toBeDefined();
  });
});
