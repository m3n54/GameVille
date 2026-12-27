'use client';

import { Suspense, useEffect, useRef, useState, useCallback } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import { useSocket } from '@/hooks/useSocket';
import { useRoom } from '@/hooks/useRoom';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import PlayerList from '@/components/room/PlayerList';
import ChatBox from '@/components/room/ChatBox';
import EmojiReactions from '@/components/room/EmojiReactions';
import ConnectionStatus from '@/components/room/ConnectionStatus';
import GameErrorBanner from '@/components/room/GameErrorBanner';
import TurnStatusBar from '@/components/room/TurnStatusBar';
import CopyRoomActions from '@/components/room/CopyRoomActions';
import { getMaxPlayersForGame, canAddBot } from '@/lib/botUtils';
import type { SyncTurnMeta } from '@/hooks/useTurnStatus';
import dynamic from 'next/dynamic';
import JoinRoom from '@/components/lobby/JoinRoom';
import type { GameType, SnakesLaddersState, HangmanState, SeaBattlePlayerView, MinesweeperView, JuraganKotaView } from '@/types';

const GameLoadingFallback = () => (
  <div className="p-8 text-center text-cute-muted font-bold">Memuat permainan...</div>
);

const SnakesLaddersContainer = dynamic(
  () => import('@/components/games/snakes-ladders/SnakesLaddersContainer'),
  { loading: GameLoadingFallback },
);
const HangmanContainer = dynamic(
  () => import('@/components/games/hangman/HangmanContainer'),
  { loading: GameLoadingFallback },
);
const SeaBattleContainer = dynamic(
  () => import('@/components/games/sea-battle/SeaBattleContainer'),
  { loading: GameLoadingFallback },
);
const MinesweeperContainer = dynamic(
  () => import('@/components/games/minesweeper/MinesweeperContainer'),
  { loading: GameLoadingFallback },
);
const JuraganKotaContainer = dynamic(
  () => import('@/components/games/juragan-kota/JuraganKotaContainer'),
  { loading: GameLoadingFallback },
);

function RoomPageContent() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const pin = params.pin as string;
  const wantsSpectate = searchParams.get('spectate') === '1';

  const { socket, connected, reconnecting } = useSocket();
  const {
    room,
    players,
    myId,
    isSpectator,
    spectatorCount,
    spectateEndedReason,
    error,
    clearError,
    leaveRoom,
    returnToLobby,
    toggleReady,
    selectGame,
    startGame,
    rematchGame,
    syncRoom,
    joinRoom,
    addBot,
    removeBot,
    setRoomVisibility,
    spectateRoom,
    leaveSpectate,
    submitting,
  } = useRoom(socket);

  const [gameState, setGameState] = useState<unknown>(null);
  const [syncTurnMeta, setSyncTurnMeta] = useState<SyncTurnMeta | null>(null);
  const [gameActive, setGameActive] = useState(false);
  const [gameWinner, setGameWinner] = useState<{ id: string; name: string } | null>(null);
  const [gameSession, setGameSession] = useState(0);
  const [isRematching, setIsRematching] = useState(false);
  const [spectateJoinError, setSpectateJoinError] = useState<string | null>(null);
  const hasHydratedStateRef = useRef(false);
  const hasHydratedTurnRef = useRef(false);
  // F9 fix: when the user pastes /room/[pin] but isn't a member yet (new socket,
  // new tab), room:sync fails silently and we should show a join form pre-filled
  // with the PIN, NOT redirect back to landing. Track a brief grace window
  // before deciding we need to show the form.
  const [showJoinForm, setShowJoinForm] = useState(false);
  // FE-F2: track the previous connected flag so a false→true transition
  // (reconnect) triggers exactly one re-sync.
  const prevConnected = useRef(connected);
  // FE-H3: per-page "ever had room" flag — set INSIDE syncRoom/spectateRoom ack
  // callbacks (the only server-side signal that the user joined/spectated this PIN).
  const everHadRoomRef = useRef(false);
  // H5: guard against the mount-sync effect and the reconnect effect both
  // calling `syncRoom`/`spectateRoom` in the same tick.
  const isSyncingRef = useRef(false);
  const leavingRoomRef = useRef(false);
  const leavingSpectateRef = useRef(false);
  const roomMatchesPin = Boolean(room && room.pin === pin);
  const prevRoomStateRef = useRef(roomMatchesPin ? room?.state : undefined);
  const mountedRef = useRef(true);
  const spectateEndedReasonRef = useRef(spectateEndedReason);
  spectateEndedReasonRef.current = spectateEndedReason;
  const spectateJoinErrorRef = useRef(spectateJoinError);
  spectateJoinErrorRef.current = spectateJoinError;
  const isSpectatorRef = useRef(isSpectator);
  isSpectatorRef.current = isSpectator;
  const leaveSpectateRef = useRef(leaveSpectate);
  leaveSpectateRef.current = leaveSpectate;

  // Ensure navigating away via browser Back cleans up spectator membership.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (isSpectatorRef.current) {
        leaveSpectateRef.current();
      }
    };
  }, []);

  const runSpectateSync = useCallback(() => {
    if (isSyncingRef.current || leavingSpectateRef.current) return;
    isSyncingRef.current = true;
    spectateRoom(
      pin,
      (state, turnMeta) => {
        if (!mountedRef.current || leavingSpectateRef.current) return;
        if (state != null) {
          hasHydratedStateRef.current = true;
          if (turnMeta) hasHydratedTurnRef.current = true;
          setGameState(state);
          setSyncTurnMeta(turnMeta ?? null);
          setGameActive(true);
        }
      },
      (ok, errMsg) => {
        isSyncingRef.current = false;
        if (!mountedRef.current || leavingSpectateRef.current) {
          if (ok) leaveSpectate();
          return;
        }
        if (ok) {
          everHadRoomRef.current = true;
          setSpectateJoinError(null);
        } else {
          setSpectateJoinError(errMsg ?? 'Tidak dapat menonton ruang ini.');
        }
      },
    );
  }, [pin, spectateRoom, leaveSpectate]);

  const runPlayerSync = useCallback(() => {
    if (isSyncingRef.current || leavingRoomRef.current) return;
    isSyncingRef.current = true;
    syncRoom(
      pin,
      (state, turnMeta) => {
        if (!mountedRef.current || leavingRoomRef.current) return;
        if (state != null) {
          hasHydratedStateRef.current = true;
          if (turnMeta) hasHydratedTurnRef.current = true;
          setGameState(state);
          setSyncTurnMeta(turnMeta ?? null);
          setGameActive(true);
        }
      },
      (ok) => {
        isSyncingRef.current = false;
        if (!mountedRef.current || leavingRoomRef.current) return;
        if (ok) everHadRoomRef.current = true;
      },
    );
  }, [pin, syncRoom]);

  // After navigation the component is fresh — ask the server for room state
  // (or join as a spectator when ?spectate=1 is present).
  useEffect(() => {
    if (!socket || !connected || leavingSpectateRef.current || leavingRoomRef.current) return;
    if (room && room.pin === pin) {
      if (!wantsSpectate || isSpectator || myId) return;
    }
    if (wantsSpectate) {
      if (spectateEndedReason || spectateJoinError) return;
      runSpectateSync();
      return;
    }
    runPlayerSync();
  }, [
    socket,
    connected,
    pin,
    room,
    wantsSpectate,
    isSpectator,
    myId,
    spectateEndedReason,
    spectateJoinError,
    runSpectateSync,
    runPlayerSync,
  ]);

  // F9 fix: if 1.5s after a successful socket connect we still have no room,
  // we're not a member of this PIN. Show the join form pre-filled with the PIN.
  // Skip when entering via ?spectate=1.
  useEffect(() => {
    if (roomMatchesPin) everHadRoomRef.current = true;
  }, [roomMatchesPin]);
  useEffect(() => {
    if (!connected || wantsSpectate || roomMatchesPin) {
      setShowJoinForm(false);
      return;
    }
    if (everHadRoomRef.current) return;
    const t = window.setTimeout(() => {
      if (!roomMatchesPin) setShowJoinForm(true);
    }, 1500);
    return () => window.clearTimeout(t);
  }, [connected, wantsSpectate, roomMatchesPin]);

  // FE-F2: on reconnect the server sees us as a brand-new connection with a new
  // socket.id. Re-sync immediately so membership + game state are restored.
  useEffect(() => {
    if (!connected) {
      setIsRematching(false);
    }
    if (!prevConnected.current && connected && socket) {
      setIsRematching(false);
      if (leavingSpectateRef.current || leavingRoomRef.current) {
        prevConnected.current = connected;
        return;
      }
      if (wantsSpectate || isSpectator) {
        if (spectateEndedReasonRef.current || spectateJoinErrorRef.current) {
          prevConnected.current = connected;
          return;
        }
        hasHydratedStateRef.current = false;
        hasHydratedTurnRef.current = false;
        setGameState(null);
        setSyncTurnMeta(null);
        setGameActive(false);
        setGameWinner(null);
        runSpectateSync();
      } else {
        hasHydratedStateRef.current = false;
        hasHydratedTurnRef.current = false;
        setGameState(null);
        setSyncTurnMeta(null);
        setGameActive(false);
        setGameWinner(null);
        runPlayerSync();
      }
    }
    prevConnected.current = connected;
  }, [connected, socket, wantsSpectate, isSpectator, runSpectateSync, runPlayerSync]);

  // F8 fix: always off() by named handler — never off(eventName), which nukes
  // listeners registered by the active game container on the same singleton.
  useEffect(() => {
    if (!socket) return;

    const onStarted = () => {
      // WS-E + P1-5: clear stale state & winner modal before remounting container
      hasHydratedStateRef.current = false;
      hasHydratedTurnRef.current = false;
      setGameState(null);
      setSyncTurnMeta(null);
      setGameWinner(null);
      setGameActive(true);
      setIsRematching(false);
      setGameSession((s) => s + 1);
    };
    const onState = (state: unknown) => {
      // P1-16: only hydrate initial state per session — active containers own
      // incremental game:state updates, avoiding full RoomPage re-renders per move.
      if (!hasHydratedStateRef.current) {
        hasHydratedStateRef.current = true;
        setGameState(state);
      }
    };
    const onAction = (data: unknown) => {
      if (hasHydratedTurnRef.current) return;
      if (!data || typeof data !== 'object') return;
      const action = data as {
        type?: unknown;
        nextPlayerId?: unknown;
        turnRemainingMs?: unknown;
        turnDurationMs?: unknown;
      };
      if (action.type === 'turn') {
        hasHydratedTurnRef.current = true;
        setSyncTurnMeta({
          turnPlayerId: typeof action.nextPlayerId === 'string' ? action.nextPlayerId : undefined,
          turnRemainingMs: typeof action.turnRemainingMs === 'number' ? action.turnRemainingMs : null,
          turnDurationMs: typeof action.turnDurationMs === 'number' ? action.turnDurationMs : undefined,
        });
      }
    };
    const onOver = (data: { winnerId: string; winnerName: string }) => {
      setGameWinner({ id: data.winnerId, name: data.winnerName });
      setGameActive(true);
      setIsRematching(false);
    };

    socket.on('game:started', onStarted);
    socket.on('game:state', onState);
    socket.on('game:action', onAction);
    socket.on('game:over', onOver);

    return () => {
      socket.off('game:started', onStarted);
      socket.off('game:state', onState);
      socket.off('game:action', onAction);
      socket.off('game:over', onOver);
    };
  }, [socket]);

  useEffect(() => {
    if (error && isRematching) {
      setIsRematching(false);
    }
  }, [error, isRematching]);

  // P0-3: keep all clients synchronized when the server transitions a room
  // FROM playing/finished back TO 'waiting' (via host room:returnToLobby or post-game exit).
  // Checking the transition prevents undoing game:started before room:state arrives.
  const currentRoomState = roomMatchesPin ? room?.state : undefined;
  useEffect(() => {
    const prevState = prevRoomStateRef.current;
    prevRoomStateRef.current = currentRoomState;
    if (
      (prevState === 'finished' || prevState === 'playing') &&
      currentRoomState === 'waiting' &&
      (gameActive || gameWinner != null)
    ) {
      hasHydratedStateRef.current = false;
      hasHydratedTurnRef.current = false;
      setGameActive(false);
      setGameWinner(null);
      setGameState(null);
      setSyncTurnMeta(null);
      setIsRematching(false);
    }
  }, [currentRoomState, gameActive, gameWinner]);

  const isHost = !isSpectator && (players.find(p => p.id === myId)?.isHost ?? false);
  // P1-15: match server's canStartGame — host is exempt from toggling ready.
  const allReady = players.length >= 2 && players.every(p => p.isReady || p.isHost);
  const me = players.find(p => p.id === myId);
  const myNickname = me?.nickname ?? '';

  const handleLeave = useCallback(() => {
    leavingRoomRef.current = true;
    everHadRoomRef.current = false;
    hasHydratedStateRef.current = false;
    hasHydratedTurnRef.current = false;
    setGameActive(false);
    setGameState(null);
    setSyncTurnMeta(null);
    setGameWinner(null);
    leaveRoom();
    router.push('/');
  }, [leaveRoom, router]);

  const handleLeaveSpectate = useCallback(() => {
    leavingSpectateRef.current = true;
    everHadRoomRef.current = false;
    hasHydratedStateRef.current = false;
    hasHydratedTurnRef.current = false;
    setGameActive(false);
    setGameState(null);
    setSyncTurnMeta(null);
    setGameWinner(null);
    setSpectateJoinError(null);
    leaveSpectate();
    router.push('/');
  }, [leaveSpectate, router]);

  const handleReturnToLobby = useCallback(() => {
    hasHydratedStateRef.current = false;
    hasHydratedTurnRef.current = false;
    setGameWinner(null);
    setGameActive(false);
    setGameState(null);
    setSyncTurnMeta(null);
    returnToLobby();
  }, [returnToLobby]);

  if (spectateEndedReason || (wantsSpectate && spectateJoinError)) {
    const reason = spectateEndedReason ?? spectateJoinError ?? 'Sesi menonton telah berakhir.';
    return (
      <main className="min-h-screen flex flex-col items-center justify-center p-4">
        <h1 className="sr-only">Mode Penonton Berakhir</h1>
        <ConnectionStatus reconnecting={reconnecting} />
        <Card title="👁️ Mode Penonton Berakhir" className="max-w-md w-full flex-none text-center">
          <p className="text-cute-muted mb-6">{reason}</p>
          <Button onClick={handleLeaveSpectate} className="w-full">
            ← Kembali ke Beranda
          </Button>
        </Card>
      </main>
    );
  }

  if (!connected || !roomMatchesPin || !room || (!isSpectator && !myId)) {
    // F9: paste-URL flow — show the join form instead of redirecting away.
    if (showJoinForm) {
      return (
        <main className="min-h-screen flex flex-col items-center justify-center p-4">
          <h1 className="sr-only">Masuk Ruang {pin}</h1>
          <ConnectionStatus reconnecting={reconnecting} />
          <Card title={`🔗 Masuk Ruang ${pin}`} className="max-w-md w-full flex-none">
            <JoinRoom
              initialPin={pin}
              onJoin={(p, nickname, color, emoji) => joinRoom(p, nickname, color, emoji)}
              error={error}
              submitting={submitting}
            />
          </Card>
        </main>
      );
    }
    return (
      <main className="min-h-screen">
        <h1 className="sr-only">Menghubungkan ke Ruang {pin}</h1>
        <ConnectionStatus reconnecting={reconnecting} />
        <div className="flex items-center justify-center" style={{ minHeight: '80vh' }}>
          <p className="text-cute-muted text-xl">
            {wantsSpectate ? 'Menghubungkan sebagai penonton...' : 'Menghubungkan ke ruang...'}
          </p>
        </div>
      </main>
    );
  }

  if (gameActive && room.gameType) {
    const effectiveMyId = isSpectator ? '__spectator__' : myId;
    const effectiveIsHost = isSpectator ? false : isHost;

    const renderGame = () => {
      // L-5: containers must not derive identity from socket.id — it changes
      // on every websocket reconnect. Pass the stable myId (or '__spectator__'
      // in spectator mode) down instead.
      switch (room.gameType) {
        case 'snakes-ladders':
          return <SnakesLaddersContainer socket={socket!} state={gameState as SnakesLaddersState} myId={effectiveMyId} players={players} />;
        case 'hangman':
          return <HangmanContainer socket={socket!} state={gameState as HangmanState} myId={effectiveMyId} players={players} isHost={effectiveIsHost} />;
        case 'sea-battle':
          return <SeaBattleContainer socket={socket!} state={gameState as SeaBattlePlayerView} myId={effectiveMyId} players={players} isSpectator={isSpectator} />;
        case 'minesweeper':
          return <MinesweeperContainer socket={socket!} state={gameState as MinesweeperView} myId={effectiveMyId} players={players} isHost={effectiveIsHost} />;
        case 'juragan-kota':
          return <JuraganKotaContainer socket={socket!} state={gameState as JuraganKotaView} myId={effectiveMyId} players={players} isSpectator={isSpectator} />;
        default:
          return <p>Game tidak dikenal</p>;
      }
    };

    return (
      <div className="min-h-screen p-4 flex flex-col lg:flex-row gap-4">
        <ConnectionStatus reconnecting={reconnecting} />
        <main className="flex-1 min-w-0">
          <h1 className="text-base font-extrabold text-cute-text mb-2 flex items-center gap-1.5">
            <span aria-hidden="true">🎮</span>
            <span>{room.name}</span>
          </h1>
          {isSpectator ? (
            <div className="bg-blue-50 border border-secondary/40 rounded-cute shadow-soft px-4 py-2.5 mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-cute-text">
                <span>👁️ Mode Penonton — Hanya Melihat</span>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-white border border-secondary/30 text-xs font-bold text-cute-muted">
                  👁️ {spectatorCount}
                </span>
              </div>
              <Button size="sm" variant="ghost" onClick={handleLeaveSpectate}>
                ← Keluar Menonton
              </Button>
            </div>
          ) : (
            spectatorCount > 0 && (
              <div className="flex justify-end mb-2">
                <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white/90 border border-gray-200 text-xs font-bold text-cute-muted shadow-soft">
                  👁️ {spectatorCount}
                </span>
              </div>
            )
          )}
          <TurnStatusBar
            key={`turn-${gameSession}`}
            socket={socket}
            gameType={room.gameType}
            initialGameState={gameState}
            initialSyncTurn={syncTurnMeta}
            players={players}
            myId={effectiveMyId}
            isGameOver={gameWinner != null}
          />
          <div key={gameSession}>{renderGame()}</div>
        </main>
        <div className="w-full lg:w-80 lg:shrink-0 space-y-4">
          <GameErrorBanner message={error} onDismiss={clearError} />
          {!isSpectator && (
            <ChatBox socket={socket!} myNickname={myNickname} myId={myId!} roomPin={pin} />
          )}
          <EmojiReactions socket={socket!} />
          {!isSpectator && (
            <Button variant="ghost" onClick={() => { setGameActive(false); handleLeave(); }}>
              ← Keluar
            </Button>
          )}
        </div>
        {gameWinner && (
          <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50">
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              className="bg-white p-8 rounded-cute shadow-soft text-center max-w-sm mx-4"
            >
              {(() => {
                const isTeamWin = gameWinner.id === 'team';
                const isTeamLoss = gameWinner.id === 'none';
                if (isSpectator) {
                  const emoji = isTeamLoss ? '😵' : isTeamWin ? '🎉' : '🏆';
                  const title = isTeamLoss
                    ? 'Tim Kalah!'
                    : isTeamWin
                      ? 'Tim Menang! 🎉'
                      : `${gameWinner.name} Menang!`;
                  return (
                    <>
                      <p className="text-5xl mb-4">{emoji}</p>
                      <h2 className="text-2xl font-bold text-cute-text mb-2">{title}</h2>
                      <p className="text-cute-muted mb-6">Game selesai!</p>
                    </>
                  );
                }
                const iWon = !isTeamLoss && (isTeamWin || gameWinner.id === myId);
                const emoji = isTeamLoss ? '😵' : iWon ? '🎉' : '🙌';
                const title = isTeamLoss
                  ? 'Tim Kalah!'
                  : isTeamWin
                    ? 'Tim Menang! 🎉'
                    : iWon
                      ? 'Kamu Menang!'
                      : `${gameWinner.name} Menang!`;
                return (
                  <>
                    <p className="text-5xl mb-4">{emoji}</p>
                    <h2 className="text-2xl font-bold text-cute-text mb-2">{title}</h2>
                    <p className="text-cute-muted mb-6">Game selesai!</p>
                  </>
                );
              })()}
              {isSpectator ? (
                <div className="space-y-3">
                  <Button onClick={handleLeaveSpectate} className="w-full">
                    ← Kembali ke Beranda
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  {error && (
                    <div className="mb-2 text-sm text-red-600 bg-red-50 p-2.5 rounded-cute flex items-center justify-between text-left">
                      <span>⚠️ {error}</span>
                      <button onClick={clearError} className="text-xs font-bold text-red-500 hover:text-red-700 ml-2">✕</button>
                    </div>
                  )}
                  {isHost ? (
                    <>
                      <Button
                        onClick={() => {
                          clearError();
                          setIsRematching(true);
                          rematchGame();
                        }}
                        disabled={isRematching}
                        className="w-full"
                      >
                        {isRematching ? '⏳ Menyiapkan game...' : '🔁 Main Lagi'}
                      </Button>
                      <Button variant="secondary" onClick={handleReturnToLobby} className="w-full">
                        🔄 Kembali ke Lobby
                      </Button>
                    </>
                  ) : (
                    <div className="bg-cute-bg rounded-cute py-2.5 px-4 text-sm text-cute-muted flex items-center justify-center gap-2 animate-pulse">
                      <span>⏳</span>
                      <span>Menunggu host memulai ulang...</span>
                    </div>
                  )}
                  <Button variant="ghost" onClick={handleLeave} className="w-full">
                    🚪 Keluar Ruang
                  </Button>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </div>
    );
  }

  // Defensive guard: a spectator should never see interactive lobby controls.
  if (isSpectator) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center p-4">
        <h1 className="sr-only">Mode Penonton</h1>
        <ConnectionStatus reconnecting={reconnecting} />
        <Card title="👁️ Mode Penonton" className="max-w-md w-full flex-none text-center">
          <p className="text-cute-muted mb-6">Menunggu permainan dimulai atau selesai...</p>
          <Button onClick={handleLeaveSpectate} className="w-full">
            ← Kembali ke Beranda
          </Button>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen p-4 md:p-8">
      <ConnectionStatus reconnecting={reconnecting} />
      <div className="max-w-4xl mx-auto pt-2 space-y-3">
        <GameErrorBanner message={error} onDismiss={clearError} />
      </div>
      <div className="max-w-4xl mx-auto">
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div>
                  <h1 className="text-2xl font-bold text-cute-text">🎮 {room.name}</h1>
                  <CopyRoomActions pin={pin} />
                </div>
                {isHost ? (
                  <button
                    type="button"
                    onClick={() => setRoomVisibility(!room.isPublic)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors shrink-0 ${
                      room.isPublic
                        ? 'bg-sky-600 hover:bg-sky-700 text-white border-sky-700 shadow-sm'
                        : 'bg-gray-100 hover:bg-gray-200 text-cute-text border-gray-300'
                    }`}
                  >
                    {room.isPublic ? '🌐 Ruang Publik' : '🔒 Ruang Privat'}
                  </button>
                ) : (
                  <span className="inline-flex items-center px-3 py-1.5 rounded-full text-xs font-bold bg-gray-100 text-cute-muted shrink-0">
                    {room.isPublic ? '🌐 Publik' : '🔒 Privat'}
                  </span>
                )}
              </div>
              <PlayerList
                players={players}
                myId={myId!}
                maxPlayers={getMaxPlayersForGame(room.gameType)}
                canManageBots={isHost && room.state === 'waiting'}
                canAddBot={canAddBot(players, room.gameType, isHost, room.state)}
                onAddBot={addBot}
                onRemoveBot={removeBot}
              />
            </Card>

            <Card title="🎯 Pilih Game">
              <div className="space-y-3">
                {(['snakes-ladders', 'hangman', 'sea-battle', 'minesweeper', 'juragan-kota'] as GameType[]).map((g) => (
                  <button
                    key={g}
                    onClick={() => isHost && selectGame(g)}
                    disabled={!isHost}
                    className={`w-full text-left p-3 rounded-cute border-2 transition-all ${
                      room.gameType === g
                        ? 'border-primary bg-pink-50'
                        : 'border-gray-100 hover:border-gray-200'
                    } ${!isHost ? 'opacity-60' : ''}`}
                  >
                    <p className="font-bold text-cute-text">
                      {g === 'snakes-ladders'
                        ? '🐍 Ular Tangga'
                        : g === 'hangman'
                          ? '💀 Hangman'
                          : g === 'sea-battle'
                            ? '⚓ Sea Battle'
                            : g === 'minesweeper'
                              ? '💣 Minesweeper'
                              : '🏙️ Juragan Kota'}
                    </p>
                    <p className="text-sm text-cute-muted">
                      {g === 'snakes-ladders'
                        ? '2-4 pemain · Dadu 2D · Papan Ular Tangga'
                        : g === 'hangman'
                          ? '2-4 pemain · Tebak kata bareng-bareng'
                          : g === 'sea-battle'
                            ? '2 pemain · Perang kapal di grid'
                            : g === 'minesweeper'
                              ? '2-4 pemain · Co-op · Hindari bom bareng'
                              : '2-4 pemain · Kartu Properti & Aksi · 3 Set Lengkap Menang'}
                    </p>
                  </button>
                ))}
              </div>
            </Card>
          </div>

          <div className="space-y-4">
            <Card>
              <div className="space-y-3">
                <Button onClick={toggleReady} variant={me?.isReady ? 'secondary' : 'primary'} className="w-full">
                  {me?.isReady ? '✅ Siap!' : '⏳ Saya Siap'}
                </Button>
                {isHost && (
                  <Button
                    onClick={startGame}
                    disabled={!allReady || !room.gameType}
                    className="w-full"
                  >
                    🚀 Mulai Game
                  </Button>
                )}
                {!isHost && (
                  <p className="text-center text-sm text-cute-muted">
                    Host yang memulai game
                  </p>
                )}
                <Button variant="ghost" onClick={handleLeave} className="w-full">
                  🚪 Keluar Ruang
                </Button>
              </div>
            </Card>

            <ChatBox socket={socket!} myNickname={myNickname} myId={myId!} roomPin={pin} />
            <EmojiReactions socket={socket!} />
          </div>
        </motion.div>
      </div>
    </main>
  );
}

export default function RoomPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen flex items-center justify-center">
          <p className="text-cute-muted text-xl">Menghubungkan ke ruang...</p>
        </main>
      }
    >
      <RoomPageContent />
    </Suspense>
  );
}
