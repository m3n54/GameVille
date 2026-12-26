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
