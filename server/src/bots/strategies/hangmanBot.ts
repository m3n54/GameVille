import type { HangmanView } from '../../types';
import type { BotStrategy } from '../types';

const LETTER_FREQ: Record<'id' | 'en', readonly string[]> = {
  id: ['A', 'N', 'E', 'I', 'R', 'T', 'K', 'S', 'U', 'M', 'G', 'L', 'P', 'D', 'O', 'B', 'H', 'J', 'C', 'Y', 'W', 'F', 'V', 'Z', 'X', 'Q'],
  en: ['E', 'A', 'R', 'I', 'O', 'T', 'N', 'S', 'L', 'C', 'U', 'D', 'P', 'M', 'H', 'G', 'B', 'F', 'Y', 'W', 'K', 'V', 'X', 'Z', 'J', 'Q'],
};

export const hangmanBot: BotStrategy<HangmanView> = {
  gameType: 'hangman',
  decideAction(view, botId) {
    if (!view || view.phase !== 'playing' || view.winner !== null) return null;
    if (view.playerOrder[view.currentTurn] !== botId) return null;

    const guessed = new Set(view.guessedLetters.map((l) => l.toUpperCase()));
    const order = LETTER_FREQ[view.language] ?? LETTER_FREQ.id;
    const candidates = order.filter((letter) => !guessed.has(letter));
    if (candidates.length === 0) return null;

    const pool = candidates.slice(0, Math.min(3, candidates.length));
    const letter = pool[Math.floor(Math.random() * pool.length)]!;
    return { type: 'guess', payload: { letter } };
  },
};
