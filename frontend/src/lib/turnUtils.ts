import type { GameType, Player } from '@/types';

export type CountdownUrgency = 'normal' | 'warning' | 'critical';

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
