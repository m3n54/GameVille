import type { GameType, Player } from '@/types';

export type CountdownUrgency = 'normal' | 'warning' | 'critical';

export interface TurnActionTimerUpdate {
  hasLiveTurn: boolean;
  updateTurnPlayerId: boolean;
  turnPlayerId: string | null;
  durationMs: number | null;
  applyRemaining: boolean;
  remainingMs: number | null;
}

/**
 * Normalizes a turn duration in milliseconds, returning null when missing or non-positive.
 */
export function normalizeTurnDuration(durationMs: unknown): number | null {
  return typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
    ? durationMs
    : null;
}

/**
 * Normalizes remaining turn milliseconds, clamping negative values to 0 or returning null when invalid.
 */
export function normalizeTurnRemaining(remainingMs: unknown): number | null {
  return typeof remainingMs === 'number' && Number.isFinite(remainingMs)
    ? Math.max(0, remainingMs)
    : null;
}

/**
 * Extracts turn-player and countdown timer updates from a `game:action` payload.
 * Returns null for action types that do not carry turn/timer sync metadata.
 */
export function resolveTurnActionTimerUpdate(data: unknown): TurnActionTimerUpdate | null {
  if (!data || typeof data !== 'object') {
    return null;
  }

  const action = data as {
    type?: unknown;
    nextPlayerId?: unknown;
    turnRemainingMs?: unknown;
    turnDurationMs?: unknown;
  };

  if (action.type === 'turn') {
    return {
      hasLiveTurn: true,
      updateTurnPlayerId: true,
      turnPlayerId: typeof action.nextPlayerId === 'string' ? action.nextPlayerId : null,
      durationMs: normalizeTurnDuration(action.turnDurationMs),
      applyRemaining: true,
      remainingMs: normalizeTurnRemaining(action.turnRemainingMs),
    };
  }

  if (action.type === 'revealResult' || action.type === 'jkUpdate') {
    const durationMs = normalizeTurnDuration(action.turnDurationMs);
    const remainingMs = normalizeTurnRemaining(action.turnRemainingMs);
    return {
      hasLiveTurn: remainingMs !== null,
      updateTurnPlayerId: false,
      turnPlayerId: null,
      durationMs,
      applyRemaining: remainingMs !== null,
      remainingMs,
    };
  }

  return null;
}

/**
 * Resolves the socket/player ID whose turn is currently active for the given
 * game state, or null if the game is not in an active turn-taking state.
 */
export function resolveTurnPlayerId(gameType: GameType | null, gameState: unknown): string | null {
  if (!gameType || !gameState || typeof gameState !== 'object') {
    return null;
  }

  const state = gameState as Record<string, unknown>;
  if (state.winner != null) {
    return null;
  }

  switch (gameType) {
    case 'snakes-ladders': {
      if (!Array.isArray(state.players) || typeof state.currentTurn !== 'number') {
        return null;
      }
      const player = state.players[state.currentTurn];
      if (!player || typeof player !== 'object') {
        return null;
      }
      const id = (player as { id?: unknown }).id;
      return typeof id === 'string' ? id : null;
    }

    case 'hangman':
    case 'minesweeper': {
      if (
        state.phase !== 'playing' ||
        !Array.isArray(state.playerOrder) ||
        typeof state.currentTurn !== 'number'
      ) {
        return null;
      }
      const id = state.playerOrder[state.currentTurn];
      return typeof id === 'string' ? id : null;
    }

    case 'sea-battle': {
      return state.phase === 'playing' &&
        typeof state.currentTurn === 'string' &&
        state.currentTurn.length > 0
        ? state.currentTurn
        : null;
    }

    case 'juragan-kota': {
      if (state.phase === 'finished') {
        return null;
      }
      if (state.phase === 'actionPending') {
        const pending = state.pendingAction;
        if (!pending || typeof pending !== 'object') {
          return null;
        }
        const pendingObj = pending as {
          targetPlayerIds?: unknown;
          respondedPlayerIds?: unknown;
          tolakChain?: unknown;
        };
        if (pendingObj.tolakChain && typeof pendingObj.tolakChain === 'object') {
          const responderId = (pendingObj.tolakChain as { responderId?: unknown }).responderId;
          return typeof responderId === 'string' && responderId.length > 0 ? responderId : null;
        }
        if (!Array.isArray(pendingObj.targetPlayerIds)) {
          return null;
        }
        const responded = new Set<string>(
          Array.isArray(pendingObj.respondedPlayerIds)
            ? pendingObj.respondedPlayerIds.filter((id): id is string => typeof id === 'string')
            : [],
        );
        const waiting = pendingObj.targetPlayerIds.find(
          (id): id is string => typeof id === 'string' && !responded.has(id),
        );
        return waiting ?? null;
      }

      if (!Array.isArray(state.players) || typeof state.currentTurn !== 'number') {
        return null;
      }
      const player = state.players[state.currentTurn];
      if (!player || typeof player !== 'object') {
        return null;
      }
      const id = (player as { id?: unknown }).id;
      return typeof id === 'string' ? id : null;
    }

    default:
      return null;
  }
}

/**
 * Converts remaining milliseconds into whole display seconds (ceiling, clamped >= 0)
 * and a visual urgency tier.
 */
export function getCountdownDisplay(remainingMs: number): {
  seconds: number;
  urgency: CountdownUrgency;
} {
  const rawSeconds = Math.ceil(remainingMs / 1000);
  const seconds = rawSeconds <= 0 || Number.isNaN(rawSeconds) ? 0 : rawSeconds;
  const urgency: CountdownUrgency =
    seconds <= 10 ? 'critical' : seconds <= 20 ? 'warning' : 'normal';
  return { seconds, urgency };
}

/**
 * Formats a player's emoji + nickname label, falling back when player is missing.
 */
export function formatPlayerLabel(
  player: Pick<Player, 'emoji' | 'nickname'> | undefined,
  fallback = 'Pemain',
): string {
  return player ? `${player.emoji} ${player.nickname}`.trim() : fallback;
}

/**
 * Formats an Indonesian status banner/log message when a player's turn times out.
 */
export function formatTimeoutMessage(
  player: Pick<Player, 'emoji' | 'nickname'> | undefined,
  timedOutAction: string,
): string {
  const label = formatPlayerLabel(player);
  return timedOutAction === 'roll'
    ? `⏰ Waktu ${label} habis — dadu dilempar otomatis!`
    : `⏰ Waktu ${label} habis — giliran dilewati!`;
}
