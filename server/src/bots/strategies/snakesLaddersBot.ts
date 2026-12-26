import type { SnakesLaddersState } from '../../types';
import type { BotStrategy } from '../types';

export const snakesLaddersBot: BotStrategy<SnakesLaddersState> = {
  gameType: 'snakes-ladders',
  decideAction(view, botId) {
    if (!view || view.winner !== null) return null;
    const current = view.players[view.currentTurn];
    if (!current || current.id !== botId) return null;
    return { type: 'roll' };
  },
};
