'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  GameType,
  Player,
  ServerToClientEvents,
} from '@/types';
import { formatTimeoutMessage, resolveTurnPlayerId } from '@/lib/turnUtils';

const DEFAULT_TURN_DURATION_MS = 90_000;
const COUNTDOWN_TICK_MS = 250;
const TIMEOUT_TOAST_MS = 4_000;

export interface SyncTurnMeta {
  turnPlayerId?: string;
  turnRemainingMs?: number | null;
  turnDurationMs?: number;
}

export interface UseTurnStatusOptions {
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  gameType: GameType | null;
  initialGameState: unknown;
  initialSyncTurn: SyncTurnMeta | null;
  players: Player[];
  myId: string | null;
  isGameOver: boolean;
}

export interface TurnStatusState {
  turnPlayerId: string | null;
  activePlayer: Player | undefined;
  isMyTurn: boolean;
  pausedForDisconnect: boolean;
  remainingMs: number | null;
  durationMs: number;
  timeoutToast: string | null;
}

function normalizeDuration(durationMs: unknown): number | null {
  return typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
    ? durationMs
    : null;
}

function normalizeRemaining(remainingMs: unknown): number | null {
  return typeof remainingMs === 'number' && Number.isFinite(remainingMs)
    ? Math.max(0, remainingMs)
    : null;
}

function isSameSyncTurnMeta(a: SyncTurnMeta | null, b: SyncTurnMeta | null): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return (
    a.turnPlayerId === b.turnPlayerId &&
    a.turnRemainingMs === b.turnRemainingMs &&
    a.turnDurationMs === b.turnDurationMs
  );
}

function cloneSyncTurnMeta(meta: SyncTurnMeta | null): SyncTurnMeta | null {
  return meta == null
    ? null
    : {
        turnPlayerId: meta.turnPlayerId,
        turnRemainingMs: meta.turnRemainingMs,
        turnDurationMs: meta.turnDurationMs,
      };
}

export function useTurnStatus(opts: UseTurnStatusOptions): TurnStatusState {
  const {
    socket,
    gameType,
    initialGameState,
    initialSyncTurn,
    players,
    myId,
    isGameOver,
  } = opts;

  const [turnPlayerId, setTurnPlayerId] = useState<string | null>(
    () => initialSyncTurn?.turnPlayerId ?? resolveTurnPlayerId(gameType, initialGameState),
  );
  const [durationMs, setDurationMs] = useState<number>(
    () => normalizeDuration(initialSyncTurn?.turnDurationMs) ?? DEFAULT_TURN_DURATION_MS,
  );
  const [remainingMs, setRemainingMs] = useState<number | null>(
    () => (isGameOver ? null : normalizeRemaining(initialSyncTurn?.turnRemainingMs)),
  );
  const [timeoutToast, setTimeoutToast] = useState<string | null>(null);
  const [timerEpoch, setTimerEpoch] = useState(0);

  const activePlayer = turnPlayerId
    ? players.find((p) => p.id === turnPlayerId)
    : undefined;
  const isMyTurn = turnPlayerId !== null && myId !== null && turnPlayerId === myId;
  const pausedForDisconnect = activePlayer?.disconnected === true;

  const playersRef = useRef<Player[]>(players);
  playersRef.current = players;

  const isGameOverRef = useRef(isGameOver);
  isGameOverRef.current = isGameOver;

  const pausedForDisconnectRef = useRef(pausedForDisconnect);
  pausedForDisconnectRef.current = pausedForDisconnect;

  const remainingMsRef = useRef<number | null>(remainingMs);
  const deadlineRef = useRef<number | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLiveTurnRef = useRef(false);

  const prevSyncTurnRef = useRef<SyncTurnMeta | null>(cloneSyncTurnMeta(initialSyncTurn));
  const prevGameStateRef = useRef<unknown>(initialGameState);
  const prevGameTypeRef = useRef<GameType | null>(gameType);

  const applyRemainingMs = useCallback((ms: number | null) => {
    const normalized = ms !== null && Number.isFinite(ms) ? Math.max(0, ms) : null;
    remainingMsRef.current = normalized;
    setRemainingMs(normalized);
    deadlineRef.current =
      normalized !== null && !isGameOverRef.current && !pausedForDisconnectRef.current
        ? performance.now() + normalized
        : null;
    setTimerEpoch((e) => e + 1);
  }, []);

  // Re-hydrate when initialSyncTurn or initialGameState arrives/changes after mount.
  useEffect(() => {
    const syncChanged = !isSameSyncTurnMeta(initialSyncTurn, prevSyncTurnRef.current);
    const stateChanged = initialGameState !== prevGameStateRef.current;
    const typeChanged = gameType !== prevGameTypeRef.current;

    if (!syncChanged && !stateChanged && !typeChanged) {
      return;
    }

    prevSyncTurnRef.current = cloneSyncTurnMeta(initialSyncTurn);
    prevGameStateRef.current = initialGameState;
    prevGameTypeRef.current = gameType;

    if (syncChanged) {
      hasLiveTurnRef.current = false;
      if (initialSyncTurn != null) {
        setTurnPlayerId(
          initialSyncTurn.turnPlayerId ?? resolveTurnPlayerId(gameType, initialGameState),
        );
        const nextDuration = normalizeDuration(initialSyncTurn.turnDurationMs);
        if (nextDuration !== null) {
          setDurationMs(nextDuration);
        }
        applyRemainingMs(normalizeRemaining(initialSyncTurn.turnRemainingMs));
      } else {
        setTurnPlayerId(resolveTurnPlayerId(gameType, initialGameState));
        applyRemainingMs(null);
      }
      return;
    }

    if ((stateChanged || typeChanged) && !hasLiveTurnRef.current) {
      setTurnPlayerId(resolveTurnPlayerId(gameType, initialGameState));
    }
  }, [gameType, initialGameState, initialSyncTurn, applyRemainingMs]);

  // Subscribe to turn, revealResult, turnTimeout, and game:over socket events.
  useEffect(() => {
    if (!socket) return;

    const handleAction = (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const action = data as {
        type?: unknown;
        nextPlayerId?: unknown;
        turnRemainingMs?: unknown;
        turnDurationMs?: unknown;
        who?: unknown;
        timedOutAction?: unknown;
      };

      if (action.type === 'turn') {
        hasLiveTurnRef.current = true;
        setTurnPlayerId(typeof action.nextPlayerId === 'string' ? action.nextPlayerId : null);
        const nextDuration = normalizeDuration(action.turnDurationMs);
        if (nextDuration !== null) {
          setDurationMs(nextDuration);
        }
        applyRemainingMs(normalizeRemaining(action.turnRemainingMs));
      } else if (action.type === 'revealResult') {
        const nextDuration = normalizeDuration(action.turnDurationMs);
        if (nextDuration !== null) {
          setDurationMs(nextDuration);
        }
        const nextRemaining = normalizeRemaining(action.turnRemainingMs);
        if (nextRemaining !== null) {
          hasLiveTurnRef.current = true;
          applyRemainingMs(nextRemaining);
        }
      } else if (action.type === 'turnTimeout') {
        const whoId = typeof action.who === 'string' ? action.who : undefined;
        const timedOutPlayer = whoId
          ? playersRef.current.find((p) => p.id === whoId)
          : undefined;
        const timedOutAction =
          typeof action.timedOutAction === 'string' ? action.timedOutAction : 'pass';
        setTimeoutToast(formatTimeoutMessage(timedOutPlayer, timedOutAction));
        if (toastTimerRef.current !== null) {
          clearTimeout(toastTimerRef.current);
        }
        toastTimerRef.current = setTimeout(() => {
          setTimeoutToast(null);
          toastTimerRef.current = null;
        }, TIMEOUT_TOAST_MS);
      }
    };

    const handleGameOver = () => {
      hasLiveTurnRef.current = false;
      applyRemainingMs(null);
    };

    socket.on('game:action', handleAction);
    socket.on('game:over', handleGameOver);

    return () => {
      socket.off('game:action', handleAction);
      socket.off('game:over', handleGameOver);
    };
  }, [socket, applyRemainingMs]);

  // Clear timeout toast timer on unmount.
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, []);

  // 250ms relative countdown; freezes on disconnect and stops immediately on game over.
  useEffect(() => {
    if (isGameOver) {
      hasLiveTurnRef.current = false;
      deadlineRef.current = null;
      remainingMsRef.current = null;
      setRemainingMs(null);
      return;
    }

    if (pausedForDisconnect) {
      if (deadlineRef.current !== null) {
        const frozen = Math.max(0, deadlineRef.current - performance.now());
        deadlineRef.current = null;
        remainingMsRef.current = frozen;
        setRemainingMs(frozen);
      }
      return;
    }

    const currentRemaining = remainingMsRef.current;
    if (currentRemaining === null || currentRemaining <= 0) {
      deadlineRef.current = null;
      return;
    }

    if (deadlineRef.current === null) {
      deadlineRef.current = performance.now() + currentRemaining;
    }

    const intervalId = setInterval(() => {
      if (deadlineRef.current === null) return;
      const next = Math.max(0, deadlineRef.current - performance.now());
      remainingMsRef.current = next;
      setRemainingMs(next);
      if (next <= 0) {
        deadlineRef.current = null;
        clearInterval(intervalId);
      }
    }, COUNTDOWN_TICK_MS);

    return () => {
      clearInterval(intervalId);
    };
  }, [pausedForDisconnect, isGameOver, timerEpoch]);

  return {
    turnPlayerId,
    activePlayer,
    isMyTurn,
    pausedForDisconnect,
    remainingMs,
    durationMs,
    timeoutToast,
  };
}
