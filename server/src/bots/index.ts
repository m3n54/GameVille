import type { GameType } from '../types';
import type { BotStrategy } from './types';
import { snakesLaddersBot } from './strategies/snakesLaddersBot';
import { seaBattleBot } from './strategies/seaBattleBot';
import { minesweeperBot } from './strategies/minesweeperBot';
import { hangmanBot } from './strategies/hangmanBot';
import { juraganKotaBot } from './strategies/juraganKotaBot';

const STRATEGIES: Record<GameType, BotStrategy<never>> = {
  'snakes-ladders': snakesLaddersBot,
  'sea-battle': seaBattleBot,
  'minesweeper': minesweeperBot,
  'hangman': hangmanBot,
  'juragan-kota': juraganKotaBot,
};

export function getBotStrategy(gameType: GameType): BotStrategy | undefined {
  return STRATEGIES[gameType] as BotStrategy | undefined;
}
