import type { BaseGame, GameInstance } from '../games/base';
import type { GameAction, GameType, TurnTimerMeta } from '../types';
import type { IOServer } from '../broadcaster';

export interface BotStrategy<TView = unknown> {
  gameType: GameType;
  decideAction(view: TView, botId: string): GameAction | null;
}

export type BotDelayPhase = 'setup' | 'turn';
export type BotDelayProvider = (phase: BotDelayPhase) => number;

export interface BotRunnerDeps {
  games: Map<string, GameInstance>;
  engines: Record<string, BaseGame>;
  stateForClient: (gameType: string, state: unknown, forPlayerId?: string) => unknown;
  stateForSpectator?: (gameType: string, state: unknown) => unknown;
  isPerPlayerGame?: (gameType: string) => boolean;
  computeNextTurnId: (instance: GameInstance) => string | null;
  getTurnTimerMeta: (instance: GameInstance, now?: number) => TurnTimerMeta | null;
  evictDisconnectedPlayers: (io: IOServer, roomId: string) => void;
  onPublicRoomsChanged?: () => void;
}
