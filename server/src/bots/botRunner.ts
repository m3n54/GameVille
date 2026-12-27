import { getRoom } from '../rooms';
import { dispatchEngineEvents, type IOServer } from '../broadcaster';
import type { GameInstance } from '../games/base';
import type { Room, SeaBattleState } from '../types';
import { getBotStrategy } from './index';
import type { BotDelayPhase, BotDelayProvider, BotRunnerDeps } from './types';

const BOT_TIMERS = new Map<string, NodeJS.Timeout>();

const defaultDelayProvider: BotDelayProvider = (phase) => {
  if (phase === 'setup') return 600 + Math.floor(Math.random() * 300);
  return 800 + Math.floor(Math.random() * 600);
};

let delayProvider: BotDelayProvider = defaultDelayProvider;

export function setBotDelayProvider(fn: BotDelayProvider): void {
  delayProvider = fn;
}

export function resetBotDelayProvider(): void {
  delayProvider = defaultDelayProvider;
}

export function cancelBotTurn(roomId: string): void {
  const timer = BOT_TIMERS.get(roomId);
  if (timer) {
    clearTimeout(timer);
    BOT_TIMERS.delete(roomId);
  }
}

export function cancelAllBotTurns(): void {
  for (const timer of BOT_TIMERS.values()) {
    clearTimeout(timer);
  }
  BOT_TIMERS.clear();
}

export function findActionableBotId(
  instance: GameInstance,
  room: Room,
  computeNextTurnId: (inst: GameInstance) => string | null,
): { botId: string; delayPhase: BotDelayPhase } | null {
  const s = instance.state as { winner?: unknown; phase?: string };
  if (s?.winner != null) return null;

  // Pause bots while zero connected humans are present (e.g. sole human in 60s reconnect grace).
  const hasConnectedHuman = room.players.some((p) => !p.isBot && !p.disconnected);
  if (!hasConnectedHuman) return null;

  if (instance.gameType === 'sea-battle' && s.phase === 'setup') {
    const sb = instance.state as SeaBattleState;
    const p1 = room.players.find((p) => p.id === sb.player1Id);
    if (p1?.isBot && sb.ships1.length === 0) {
      return { botId: sb.player1Id, delayPhase: 'setup' };
    }
    const p2 = room.players.find((p) => p.id === sb.player2Id);
    if (p2?.isBot && sb.ships2.length === 0) {
      return { botId: sb.player2Id, delayPhase: 'setup' };
    }
    return null;
  }

  if ((instance.gameType === 'hangman' || instance.gameType === 'minesweeper') && s.phase === 'config') {
    return null;
  }

  // For juragan-kota, computeNextTurnId already resolves the active responder
  // during phase === 'actionPending' (tolakChain.responderId or next unpaid target)
  // and the turn owner during 'play'/'discard', so reactive bot responses are
  // picked up automatically here without duplicating phase logic.
  const currentId = computeNextTurnId(instance);
  if (!currentId) return null;
  const currentPlayer = room.players.find((p) => p.id === currentId);
  if (!currentPlayer?.isBot) return null;
  return { botId: currentId, delayPhase: 'turn' };
}

export function scheduleBotTurnIfNeeded(io: IOServer, roomId: string, deps: BotRunnerDeps): void {
  if (BOT_TIMERS.has(roomId)) return;

  const room = getRoom(roomId);
  const instance = deps.games.get(roomId);
  if (!room || !instance || room.state !== 'playing') return;

  const target = findActionableBotId(instance, room, deps.computeNextTurnId);
  if (!target) return;

  const delay = Math.max(0, delayProvider(target.delayPhase));
  const timer = setTimeout(() => {
    BOT_TIMERS.delete(roomId);
    executeBotStep(io, roomId, deps);
  }, delay);
  timer.unref();
  BOT_TIMERS.set(roomId, timer);
}

export function fallbackActionFor(instance: GameInstance): { type: string; payload?: unknown } | null {
  const phase = (instance.state as { phase?: string }).phase;
  if (instance.gameType === 'sea-battle' && phase === 'setup') {
    return { type: 'autoPlace' };
  }
  if (instance.gameType === 'snakes-ladders') {
    return { type: 'roll' };
  }
  if (instance.gameType === 'juragan-kota') {
    return { type: 'pass' };
  }
  if ((instance.gameType === 'minesweeper' || instance.gameType === 'sea-battle') && phase === 'playing') {
    return { type: 'pass' };
  }
  return null;
}

function executeBotStep(io: IOServer, roomId: string, deps: BotRunnerDeps): void {
  const room = getRoom(roomId);
  const instance = deps.games.get(roomId);
  if (!room || !instance || room.state !== 'playing') return;

  const target = findActionableBotId(instance, room, deps.computeNextTurnId);
  if (!target) return;

  const engine = deps.engines[instance.gameType];
  const strategy = getBotStrategy(instance.gameType);
  if (!engine || !strategy) return;

  let action = null;
  try {
    const projected = deps.stateForClient(instance.gameType, instance.state, target.botId);
    action = strategy.decideAction(projected, target.botId);
  } catch (err) {
    console.error(`[Bot:${instance.gameType}] decideAction error:`, err);
  }

  const runAction = (act: { type: string; payload?: unknown }) => {
    const res = engine.handleAction(instance.state, target.botId, act);
    if (res.events.some((e) => e.type !== 'error')) {
      instance.state = res.newState;
    }
    return res;
  };

  let result: ReturnType<typeof engine.handleAction> | null = null;
  if (action) {
    try {
      result = runAction(action);
    } catch (err) {
      console.error(`[Bot:${instance.gameType}] handleAction error:`, err);
    }
  }

  const failed = !result || result.events.every((e) => e.type === 'error');
  if (failed) {
    const fallback = fallbackActionFor(instance);
    if (fallback) {
      try {
        result = runAction(fallback);
      } catch (err) {
        console.error(`[Bot:${instance.gameType}] fallback ${fallback.type} error:`, err);
        return;
      }
    } else {
      console.error(`[Bot:${instance.gameType}] bot produced no valid action for ${target.botId}`);
      return;
    }
  }

  if (!result || result.events.every((e) => e.type === 'error')) return;

  instance.lastActionAt = Date.now();
  try {
    dispatchEngineEvents(io, instance, result.events, {
      projectState: deps.stateForClient,
      projectSpectatorState: deps.stateForSpectator,
      isPerPlayer: deps.isPerPlayerGame?.(instance.gameType),
      games: deps.games,
      onAfterGameOver: (id) => {
        cancelBotTurn(id);
        deps.evictDisconnectedPlayers(io, id);
        deps.onPublicRoomsChanged?.();
      },
      getTimerMeta: (inst) => deps.getTurnTimerMeta(inst),
    });
  } catch (err) {
    console.error(`[Bot:${instance.gameType}] dispatch error:`, err);
    return;
  }

  // Schedule next step if another bot (or same bot in Minesweeper tantangan chain / Sea Battle setup) needs to act.
  scheduleBotTurnIfNeeded(io, roomId, deps);
}
