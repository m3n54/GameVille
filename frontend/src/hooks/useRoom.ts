'use client';

import { useCallback, useRef, useSyncExternalStore, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Socket } from 'socket.io-client';
import type {
  Room,
  Player,
  GameType,
  ServerToClientEvents,
  ClientToServerEvents,
  RoomAck,
  SyncAck,
  SpectateAck,
} from '@/types';
import type { SyncTurnMeta } from '@/hooks/useTurnStatus';
import {
  getRoomStoreState,
  setRoomStoreState,
  subscribeRoomStore,
} from '@/lib/roomStore';

// Lightweight per-tab identity & seat token (sessionStorage) so page reloads
// can reclaim a room seat via room:sync without trusting public nicknames alone.
const IDENTITY_KEY = 'gameville_identity';

interface StoredIdentity {
  nickname: string;
  color: string;
  emoji: string;
  seatToken?: string;
}

function saveIdentity(identity: StoredIdentity) {
  try { sessionStorage.setItem(IDENTITY_KEY, JSON.stringify(identity)); } catch {}
}

function loadIdentity(): StoredIdentity | null {
  try {
    const raw = sessionStorage.getItem(IDENTITY_KEY);
    return raw ? (JSON.parse(raw) as StoredIdentity) : null;
  } catch {
    return null;
  }
}

function clearSeatToken() {
  const existing = loadIdentity();
  if (!existing || !existing.seatToken) return;
  saveIdentity({ nickname: existing.nickname, color: existing.color, emoji: existing.emoji });
}

interface UseRoomReturn {
  room: Room | null;
  players: Player[];
  /** Stable self id — matched by saved nickname against room.players. Survives websocket reconnects (socket.id does not). */
  myId: string | null;
  isSpectator: boolean;
  spectatorCount: number;
  spectateEndedReason: string | null;
  error: string | null;
  clearError: () => void;
  /** True between emit and ack — gates the submit buttons against double-clicks. */
  submitting: boolean;
  createRoom: (name: string, nickname: string, color: string, emoji: string) => void;
  joinRoom: (pin: string, nickname: string, color: string, emoji: string) => void;
  syncRoom: (
    pin: string,
    onGameState?: (state: unknown, turnMeta?: SyncTurnMeta) => void,
    onSettled?: (ok: boolean) => void,
  ) => void;
  leaveRoom: () => void;
  returnToLobby: () => void;
  toggleReady: () => void;
  selectGame: (gameType: GameType) => void;
  startGame: () => void;
  rematchGame: () => void;
  addBot: () => void;
  removeBot: (botId: string) => void;
  setRoomVisibility: (isPublic: boolean) => void;
  spectateRoom: (
    pin: string,
    onGameState?: (state: unknown, turnMeta?: SyncTurnMeta) => void,
    onSettled?: (ok: boolean, error?: string) => void,
  ) => void;
  leaveSpectate: () => void;
}

export function useRoom(socket: Socket<ServerToClientEvents, ClientToServerEvents> | null): UseRoomReturn {
  const router = useRouter();

  // Subscribe to the module-scoped roomStore so the same `room` survives
  // landing → /room/[pin] route transitions. Without this, useState inside
  // useRoom was reset on each fresh mount, dropping the createRoom ack's
  // state and making /room/[pin] think the user wasn't a member.
  const store = useSyncExternalStore(subscribeRoomStore, getRoomStoreState, getRoomStoreState);
  const { room, myId, isSpectator, spectatorCount, spectateEndedReason, error, submitting } = store;
  const players = room?.players ?? [];

  const myPlayerIdRef = useRef<string | null>(myId);
  myPlayerIdRef.current = myId;
  // P2-10: monotonic epoch incremented on leaveRoom / leaveSpectate so any
  // in-flight syncRoom / spectateRoom ack from before leaving is discarded.
  const syncEpochRef = useRef(0);

  const resolveMyId = useCallback((updatedPlayers: Player[]): string | null => {
    if (!socket) return null;
    const identity = loadIdentity();
    const me = identity
      ? updatedPlayers.find(p => p.nickname === identity.nickname.trim())
      : undefined;
    const resolved = me?.id ?? socket.id ?? null;
    myPlayerIdRef.current = resolved;
    return resolved;
  }, [socket]);

  useEffect(() => {
    if (!socket) return;
    const onRoomState = (updated: Room) => {
      setRoomStoreState((s) => ({
        room: updated,
        myId: s.isSpectator ? null : resolveMyId(updated.players),
      }));
    };
    const onPlayerUpdate = (updatedPlayers: Player[]) => {
      setRoomStoreState((s) => {
        // P0-2: never resurrect myId from an orphan player:update when room is null
        // (e.g., right after an explicit leaveRoom() clears the store).
        if (!s.room) return {};
        const nextMyId = s.isSpectator ? null : resolveMyId(updatedPlayers);
        return { room: { ...s.room, players: updatedPlayers }, myId: nextMyId };
      });
    };
    const onSpectatorCount = (count: number) => {
      setRoomStoreState({ spectatorCount: count });
    };
    const onSpectateEnded = (data: { reason: string }) => {
      setRoomStoreState({ spectateEndedReason: data.reason });
    };
    const onDisconnect = () => {
      setRoomStoreState({ submitting: false });
    };
    socket.on('room:state', onRoomState);
    socket.on('player:update', onPlayerUpdate);
    socket.on('spectator:count', onSpectatorCount);
    socket.on('spectate:ended', onSpectateEnded);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('room:state', onRoomState);
      socket.off('player:update', onPlayerUpdate);
      socket.off('spectator:count', onSpectatorCount);
      socket.off('spectate:ended', onSpectateEnded);
      socket.off('disconnect', onDisconnect);
    };
  }, [socket, resolveMyId]);

  // FE-F7: the old global alert() popped a native dialog on EVERY room:error,
  // double-reporting alongside in-game banners and blocking the thread.
  // Errors now land in `error` state for the UI to render inline.
  useEffect(() => {
    if (!socket) return;
    const onRoomError = (err: { message: string }) => {
      setRoomStoreState({ error: err.message });
    };
    socket.on('room:error', onRoomError);
    return () => {
      socket.off('room:error', onRoomError);
    };
  }, [socket]);

  const createRoom = useCallback((name: string, nickname: string, color: string, emoji: string) => {
    if (!socket) return;
    const cleanNick = nickname.trim();
    setRoomStoreState({
      error: null,
      submitting: true,
      isSpectator: false,
      spectatorCount: 0,
      spectateEndedReason: null,
    });
    socket.timeout(10_000).emit('room:create', { name, nickname: cleanNick, color, emoji }, (err: Error | null, res?: RoomAck) => {
      if (!err && res?.ok && res.room) {
        saveIdentity({ nickname: cleanNick, color, emoji, seatToken: res.seatToken });
        setRoomStoreState({
          submitting: false,
          room: res.room,
          myId: resolveMyId(res.room.players),
          isSpectator: false,
          spectatorCount: 0,
          spectateEndedReason: null,
        });
        router.push(`/room/${res.room.pin}`);
      } else {
        setRoomStoreState({
          submitting: false,
          error: err ? 'Server tidak merespons. Coba lagi.' : (res?.error ?? 'Gagal membuat ruang'),
        });
      }
    });
  }, [socket, router, resolveMyId]);

  const joinRoom = useCallback((pin: string, nickname: string, color: string, emoji: string) => {
    if (!socket) return;
    const cleanNick = nickname.trim();
    setRoomStoreState({
      error: null,
      submitting: true,
      isSpectator: false,
      spectatorCount: 0,
      spectateEndedReason: null,
    });
    socket.timeout(10_000).emit('room:join', { pin, nickname: cleanNick, color, emoji }, (err: Error | null, res?: RoomAck) => {
      if (!err && res?.ok && res.room) {
        saveIdentity({ nickname: cleanNick, color, emoji, seatToken: res.seatToken });
        setRoomStoreState({
          submitting: false,
          room: res.room,
          myId: resolveMyId(res.room.players),
          isSpectator: false,
          spectatorCount: 0,
          spectateEndedReason: null,
        });
        router.push(`/room/${res.room.pin}`);
      } else {
        setRoomStoreState({
          submitting: false,
          error: err ? 'Server tidak merespons. Coba lagi.' : (res?.error ?? 'Gagal masuk ruang'),
        });
      }
    });
  }, [socket, router, resolveMyId]);

  const syncRoom = useCallback(
    (
      pin: string,
      onGameState?: (state: unknown, turnMeta?: SyncTurnMeta) => void,
      onSettled?: (ok: boolean) => void,
    ) => {
      if (!socket) {
        onSettled?.(false);
        return;
      }
      const epoch = syncEpochRef.current;
      const identity = loadIdentity();
      const nickname = identity?.nickname ?? undefined;
      const seatToken = identity?.seatToken ?? undefined;
      socket
        .timeout(10_000)
        .emit('room:sync', { pin, nickname, seatToken }, (err: Error | null, response?: SyncAck) => {
          if (syncEpochRef.current !== epoch) {
            onSettled?.(false);
            return;
          }
          if (!err && response?.ok && response.room) {
            setRoomStoreState({
              room: response.room,
              myId: resolveMyId(response.room.players),
              isSpectator: false,
              spectateEndedReason: null,
            });
            if (onGameState && response.gameState != null) {
              onGameState(response.gameState, {
                turnPlayerId: response.turnPlayerId,
                turnRemainingMs: response.turnRemainingMs,
                turnDurationMs: response.turnDurationMs,
              });
            }
            onSettled?.(true);
          } else {
            onSettled?.(false);
          }
        });
    },
    [socket, resolveMyId],
  );

  const leaveRoom = useCallback(() => {
    syncEpochRef.current += 1;
    socket?.emit('room:leave');
    clearSeatToken();
    setRoomStoreState({
      room: null,
      myId: null,
      isSpectator: false,
      spectatorCount: 0,
      spectateEndedReason: null,
      error: null,
    });
  }, [socket]);

  const returnToLobby = useCallback(() => {
    socket?.emit('room:returnToLobby');
  }, [socket]);

  const clearError = useCallback(() => {
    setRoomStoreState({ error: null });
  }, []);

  const toggleReady = useCallback(() => {
    if (!room) return;
    const me = (room.players).find(p => p.id === myPlayerIdRef.current);
    socket?.emit('player:ready', { ready: !me?.isReady });
  }, [socket, room]);

  const selectGame = useCallback((gameType: GameType) => {
    socket?.emit('game:select', { gameType });
  }, [socket]);

  const startGame = useCallback(() => {
    socket?.emit('game:start');
  }, [socket]);

  const rematchGame = useCallback(() => {
    socket?.emit('game:rematch');
  }, [socket]);

  const handleAckError = useCallback(
    (promise: Promise<{ ok: boolean; error?: string } | undefined>) => {
      void promise
        .then((res) => {
          if (res && !res.ok && res.error) {
            setRoomStoreState({ error: res.error });
          }
        })
        .catch(() => {
          setRoomStoreState({ error: 'Server tidak merespons. Coba lagi.' });
        });
    },
    [],
  );

  const addBot = useCallback(() => {
    if (!socket) return;
    setRoomStoreState({ error: null });
    handleAckError(socket.timeout(10_000).emitWithAck('bot:add'));
  }, [socket, handleAckError]);

  const removeBot = useCallback((botId: string) => {
    if (!socket) return;
    setRoomStoreState({ error: null });
    handleAckError(socket.timeout(10_000).emitWithAck('bot:remove', { botId }));
  }, [socket, handleAckError]);

  const setRoomVisibility = useCallback((isPublic: boolean) => {
    if (!socket) return;
    setRoomStoreState({ error: null });
    handleAckError(socket.timeout(10_000).emitWithAck('room:setVisibility', { isPublic }));
  }, [socket, handleAckError]);

  const spectateRoom = useCallback(
    (
      pin: string,
      onGameState?: (state: unknown, turnMeta?: SyncTurnMeta) => void,
      onSettled?: (ok: boolean, error?: string) => void,
    ) => {
      if (!socket) {
        onSettled?.(false, 'Koneksi belum siap');
        return;
      }
      const epoch = syncEpochRef.current;
      setRoomStoreState({ error: null, spectateEndedReason: null });
      socket
        .timeout(10_000)
        .emit('room:spectate', { pin }, (err: Error | null, res?: SpectateAck) => {
          if (syncEpochRef.current !== epoch) {
            onSettled?.(false);
            return;
          }
          if (!err && res?.ok && res.room) {
            setRoomStoreState({
              room: res.room,
              myId: null,
              isSpectator: true,
              spectatorCount: res.spectatorCount ?? 0,
              spectateEndedReason: null,
              error: null,
            });
            if (onGameState && res.gameState != null) {
              onGameState(res.gameState, {
                turnPlayerId: res.turnPlayerId,
                turnRemainingMs: res.turnRemainingMs,
                turnDurationMs: res.turnDurationMs,
              });
            }
            onSettled?.(true);
          } else {
            const msg = err
              ? 'Server tidak merespons. Coba lagi.'
              : (res?.error ?? 'Gagal menonton ruang');
            setRoomStoreState({
              error: msg,
              isSpectator: false,
              spectatorCount: 0,
            });
            onSettled?.(false, msg);
          }
        });
    },
    [socket],
  );

  const leaveSpectate = useCallback(() => {
    syncEpochRef.current += 1;
    socket?.emit('room:leaveSpectate');
    setRoomStoreState({
      room: null,
      myId: null,
      isSpectator: false,
      spectatorCount: 0,
      spectateEndedReason: null,
      error: null,
    });
  }, [socket]);

  return {
    room,
    players,
    myId,
    isSpectator,
    spectatorCount,
    spectateEndedReason,
    error,
    submitting,
    clearError,
    createRoom,
    joinRoom,
    syncRoom,
    leaveRoom,
    returnToLobby,
    toggleReady,
    selectGame,
    startGame,
    rematchGame,
    addBot,
    removeBot,
    setRoomVisibility,
    spectateRoom,
    leaveSpectate,
  };
}
