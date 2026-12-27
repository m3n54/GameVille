'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Socket } from 'socket.io-client';
import { motion, AnimatePresence } from 'framer-motion';
import Grid from './Grid';
import Button from '@/components/ui/Button';
import type { SeaBattlePlayerView, Player, ServerToClientEvents, ClientToServerEvents } from '@/types';
import { formatPlayerLabel } from '@/lib/turnUtils';

interface Props {
  socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  state: SeaBattlePlayerView | null;
  // L-5: stable self id from useRoom (match-by-nickname) — survives websocket
  // reconnects, unlike socket.id which changes on every reconnect.
  myId?: string | null;
  players?: Player[];
  isSpectator?: boolean;
}

// SB-1: the player's fleet specification — the server rebuilds type/hits
// from the cell layout, so IDs here only index the tray.
const FLEET: { id: string; size: number; label: string }[] = [
  { id: 'b4', size: 4, label: 'Kapal Perang' },
  { id: 'c1', size: 3, label: 'Penjelajah' },
  { id: 'c2', size: 3, label: 'Penjelajah' },
  { id: 'd2', size: 2, label: 'Perusak' },
  { id: 's1', size: 1, label: 'Kapal Selam' },
];

interface DraftShip {
  fleetId: string;
  size: number;
  cells: [number, number][];
}

// C1: the server now sends each player their OWN projection (myGrid/enemyGrid/
// myShips/enemySunkShips). The old client received both raw grids and stripped
// enemy ships locally — pointless once the payload itself was the leak.
export default function SeaBattleContainer({
  socket,
  state: initial,
  myId: myIdProp,
  players = [],
  isSpectator = false,
}: Props) {
  const [gameState, setGameState] = useState<SeaBattlePlayerView | null>(initial);

  // Hydrate if initial prop arrives after first mount while gameState is still empty
  useEffect(() => {
    if (initial && !gameState) {
      setGameState(initial);
    }
  }, [initial, gameState]);
  const [message, setMessage] = useState('');
  const [shotFeedback, setShotFeedback] = useState('');
  const [lastShot, setLastShot] = useState<{
    row: number;
    col: number;
    byMe: boolean;
    targetBoard?: 'p1' | 'p2';
  } | null>(null);
  // SB-1: draft ships live locally until Konfirmasi sends a single placeShips
  // action. The engine only accepts a complete valid fleet from an empty slot.
  const [draftShips, setDraftShips] = useState<DraftShip[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<'H' | 'V'>('H');
  const [setupHint, setSetupHint] = useState('');
  const [submittingPlacement, setSubmittingPlacement] = useState(false);
  // P2-7: dedicated message & shot feedback timer refs so concurrent events
  // cancel stale clears rather than sharing a Set.
  const messageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playersRef = useRef<Player[]>(players);
  const player1IdRef = useRef<string | null>(initial?.player1Id ?? null);
  useEffect(() => {
    playersRef.current = players;
  }, [players]);
  useEffect(() => {
    player1IdRef.current = gameState?.player1Id ?? null;
  }, [gameState?.player1Id]);
  // L-5: prefer the stable prop; the socket.id fallback keeps the container
  // usable standalone (only valid until the first reconnect swaps the id).
  // socket.id is `string | undefined` in socket.io-client 4.8 — normalize to
  // null so identity keeps a single `string | null` shape across containers.
  const myId = isSpectator ? null : (myIdProp ?? socket.id ?? null);

  // H6 + P2-7: clear dedicated pending timers on unmount.
  useEffect(() => {
    return () => {
      if (messageTimerRef.current) {
        clearTimeout(messageTimerRef.current);
        messageTimerRef.current = null;
      }
      if (shotTimerRef.current) {
        clearTimeout(shotTimerRef.current);
        shotTimerRef.current = null;
      }
    };
  }, []);

  // Sync per-player or spectator view
  useEffect(() => {
    if (!socket) return;

    const handleState = (state: unknown) => {
      setGameState(state as SeaBattlePlayerView);
    };

    socket.on('game:state', handleState);
    return () => { socket.off('game:state', handleState); };
  }, [socket]);

  const myShipsPlaced = (gameState?.myShips ?? []).length > 0;

  // SB-1 + P2-7: once the server confirms a fleet (auto or manual), clear
  // the local draft and in-flight submit lock.
  useEffect(() => {
    if (myShipsPlaced) {
      setDraftShips([]);
      setSelectedId(null);
      setSetupHint('');
      setSubmittingPlacement(false);
    }
  }, [myShipsPlaced]);

  // P2-7: release placement submit lock if server rejects placeShips/autoPlace.
  useEffect(() => {
    if (!socket) return;
    const handleRoomError = () => {
      setSubmittingPlacement(false);
    };
    socket.on('room:error', handleRoomError);
    return () => {
      socket.off('room:error', handleRoomError);
    };
  }, [socket]);

  // React to game events
  useEffect(() => {
    if (!socket) return;

    const handleAction = (data: unknown) => {
      const action = data as {
        type: string;
        playerId?: string;
        nextPlayerId?: string;
        row?: number;
        col?: number;
        hit?: boolean;
        sunkShip?: string | null;
      };

      if (action.type === 'fireResult' && typeof action.row === 'number' && typeof action.col === 'number') {
        if (isSpectator) {
          const shooterPlayer = playersRef.current.find((p) => p.id === action.playerId);
          const shooter = formatPlayerLabel(shooterPlayer, 'Pemain');
          const targetBoard: 'p1' | 'p2' = action.playerId === player1IdRef.current ? 'p2' : 'p1';
          setLastShot({ row: action.row, col: action.col, byMe: false, targetBoard });
          if (action.sunkShip) {
            setShotFeedback(`🔥 ${shooter} menenggelamkan kapal ${action.sunkShip}!`);
          } else if (action.hit) {
            setShotFeedback(`🔥 ${shooter} mengenai kapal!`);
          } else {
            setShotFeedback(`💨 Tembakan ${shooter} meleset!`);
          }
        } else {
          const byMe = action.playerId === myId;
          setLastShot({ row: action.row, col: action.col, byMe });
          if (action.sunkShip) {
            setShotFeedback(byMe ? `🔥 Kapal ${action.sunkShip} lawan tenggelam!` : `💥 Kapal ${action.sunkShip}-mu tenggelam!`);
          } else if (action.hit) {
            setShotFeedback(byMe ? '🔥 Tembakan kena!' : '💥 Kapalmu kena tembak!');
          } else {
            setShotFeedback(byMe ? '💨 Meleset!' : '💨 Tembakan lawan meleset!');
          }
        }
        if (shotTimerRef.current) clearTimeout(shotTimerRef.current);
        shotTimerRef.current = setTimeout(() => {
          setLastShot(null);
          setShotFeedback('');
          shotTimerRef.current = null;
        }, 2000);
      }

      if (action.type === 'turn') {
        if (messageTimerRef.current) {
          clearTimeout(messageTimerRef.current);
          messageTimerRef.current = null;
        }
        if (!isSpectator && action.nextPlayerId === myId) {
          setMessage('Giliranmu! Pilih target 🎯');
        } else {
          const nextPlayer = playersRef.current.find((p) => p.id === action.nextPlayerId);
          setMessage(
            isSpectator
              ? `Giliran ${formatPlayerLabel(nextPlayer, 'pemain')}...`
              : `Menunggu giliran ${formatPlayerLabel(nextPlayer, 'lawan')}...`,
          );
        }
      }

      if (action.type === 'gameStart') {
        if (messageTimerRef.current) {
          clearTimeout(messageTimerRef.current);
          messageTimerRef.current = null;
        }
        setMessage('Game dimulai! Giliran pertama! 🚀');
      }

      // Setup-phase prompt: tells the waiting player their opponent just
      // finished placing and it's their turn to place. Without this, the
      // anti-cheat projection (myShips: [] for the player who hasn't
      // placed yet) leaves no signal that they still need to act.
      if (action.type === 'shipsPlaced') {
        if (isSpectator) {
          const placer = playersRef.current.find((p) => p.id === action.playerId);
          setMessage(`${formatPlayerLabel(placer, 'Pemain')} sudah menempatkan kapal 🚢`);
        } else if (action.playerId === myId) {
          setMessage('Kapalmu sudah ditempatkan! Menunggu lawan...');
        } else {
          setMessage('Lawan sudah menempatkan kapal. Saatnya kamu! 🚢');
        }
        if (messageTimerRef.current) clearTimeout(messageTimerRef.current);
        messageTimerRef.current = setTimeout(() => {
          setMessage('');
          messageTimerRef.current = null;
        }, 3000);
      }
    };

    socket.on('game:action', handleAction);
    return () => { socket.off('game:action', handleAction); };
  }, [socket, myId, isSpectator]);

  const autoPlace = useCallback(() => {
    if (isSpectator || submittingPlacement) return;
    setSubmittingPlacement(true);
    socket.emit('game:action', { type: 'autoPlace' });
    setSetupHint('');
    setMessage('Menempatkan kapal...');
  }, [socket, isSpectator, submittingPlacement]);

  // SB-1: lightweight client mirror of the server buffer rule — reject early
  // on clicks that the engine would reject anyway (UX is instant, not ack).
  const canPlaceDraft = (cells: [number, number][]): string | null => {
    for (const [r, c] of cells) {
      if (r < 0 || r > 9 || c < 0 || c > 9) return 'Kapal keluar dari papan!';
      for (const d of draftShips) {
        for (const [dr, dc] of d.cells) {
          if (Math.max(Math.abs(r - dr), Math.abs(c - dc)) <= 1) {
            return 'Kapal tidak boleh menempel atau tumpang tindih!';
          }
        }
      }
    }
    return null;
  };

  const handleSetupClick = useCallback((row: number, col: number) => {
    if (isSpectator) return;
    // Clicking a placed draft ship picks it back up.
    const hit = draftShips.find((d) => d.cells.some(([r, c]) => r === row && c === col));
    if (hit) {
      setDraftShips((prev) => prev.filter((d) => d.fleetId !== hit.fleetId));
      setSetupHint('Kapal diambil kembali — letakkan lagi dari daftar.');
      return;
    }
    if (draftShips.length >= 5) {
      setSetupHint('Semua 5 kapal sudah ditaruh — klik kapal di papan untuk memindahkan, atau klik Konfirmasi.');
      return;
    }
    if (selectedId == null) {
      setSetupHint('Pilih kapal dulu dari daftar di atas.');
      return;
    }
    const entry = FLEET.find((f) => f.id === selectedId);
    if (!entry) return;
    if (draftShips.some((d) => d.fleetId === entry.id)) {
      setSelectedId(null);
      return;
    }
    const cells: [number, number][] = [];
    for (let i = 0; i < entry.size; i++) {
      cells.push(orientation === 'H' ? [row, col + i] : [row + i, col]);
    }
    const problem = canPlaceDraft(cells);
    if (problem) {
      setSetupHint(problem);
      return;
    }
    const next = [...draftShips, { fleetId: entry.id, size: entry.size, cells }];
    setDraftShips(next);
    // P1-8: advance to the NEXT unplaced ship of the same size (e.g. c1 → c2),
    // never keep the already-placed entry.id.
    const nextOfSize = FLEET.find((f) => f.size === entry.size && !next.some((d) => d.fleetId === f.id));
    setSelectedId(nextOfSize ? nextOfSize.id : null);
    setSetupHint('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, draftShips, selectedId, orientation, isSpectator]);

  const confirmPlacement = useCallback(() => {
    if (isSpectator || draftShips.length !== 5 || submittingPlacement) return;
    setSubmittingPlacement(true);
    socket.emit('game:action', { type: 'placeShips', payload: { ships: draftShips.map(({ cells }) => ({ cells })) } });
    setSetupHint('');
    setMessage('Menempatkan kapal...');
  }, [socket, draftShips, isSpectator, submittingPlacement]);

  const resetDraft = useCallback(() => {
    setDraftShips([]);
    setSetupHint('');
  }, []);

  const fire = useCallback((row: number, col: number) => {
    if (isSpectator) return;
    const grid = gameState?.enemyGrid;
    if (!gameState || gameState.phase !== 'playing') return;
    // Enemy grid cells are only 'H'/'M'/' ' — an unfired cell is ' '
    // ('S' never reaches us while playing).
    if (!grid || !grid[row] || grid[row][col] !== ' ') return;
    socket.emit('game:action', { type: 'fire', payload: { row, col } });
  }, [socket, gameState, isSpectator]);

  const myGrid = useMemo(() => gameState?.myGrid ?? [], [gameState?.myGrid]);
  const isSetup = gameState?.phase === 'setup';
  // P2-7: O(1) lookup via Set<"r,c"> memoized on grid/draft changes.
  const previewGrid = useMemo(() => {
    if (isSpectator || !isSetup || draftShips.length === 0) return myGrid;
    const occupied = new Set<string>();
    for (const d of draftShips) {
      for (const [r, c] of d.cells) {
        occupied.add(`${r},${c}`);
      }
    }
    return myGrid.map((row, r) =>
      row.map((cell, c) => (occupied.has(`${r},${c}`) ? 'S' : cell)),
    );
  }, [isSpectator, isSetup, draftShips, myGrid]);

  if (!gameState) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-cute-muted text-xl">Memuat game...</p>
      </div>
    );
  }

  const enemyGrid = gameState.enemyGrid ?? [];
  const myShips = gameState.myShips ?? [];

  const isMyTurn = !isSpectator && !!gameState.currentTurn && gameState.currentTurn === myId;
  const isOver = gameState.phase === 'finished';

  const p1 = players.find((p) => p.id === gameState.player1Id);
  const p2 = players.find((p) => p.id === gameState.player2Id);
  const p1Label = formatPlayerLabel(p1, 'Pemain 1');
  const p2Label = formatPlayerLabel(p2, 'Pemain 2');

  const opponent = myId ? players.find((p) => p.id !== myId) : undefined;
  const opponentLabel = formatPlayerLabel(opponent, 'Lawan');
  const winnerPlayer = gameState.winner ? players.find((p) => p.id === gameState.winner) : undefined;
  // Setup-turn indicator: highlights "your turn to place" when both
  // conditions hold — game is in setup, and the engine's currentTurn
  // points at us. Sea-battle keeps state.currentTurn = player1 throughout
  // setup (no per-tick rotation), so this lights up for player1 from
  // the start and switches to player2 once player1 finishes. Both can
  // still click the button any time during setup; this is purely UX.
  const isMySetupTurn = isSetup && isMyTurn;
  // Opponent has placed when their side has any ships. Used to render a
  // confirmation hint so player2 knows they're racing player1, not alone.
  const enemyShipsPlaced = gameState.enemyShipsPlaced ?? 0;
  // SB-1 + P1-8: keep own board interactive throughout setup until confirmed
  // so players can still click their 5th placed ship to pick it up and move it.
  const isDrafting = !isSpectator && isSetup && !myShipsPlaced;

  const statusBannerText = isOver
    ? isSpectator
      ? `🏆 ${formatPlayerLabel(winnerPlayer, 'Pemain')} Menang! Semua kapal lawan tenggelam!`
      : gameState.winner === myId && gameState.winner !== null
        ? '🎉 Kamu Menang! Semua kapal lawan tenggelam!'
        : '😵 Kamu Kalah... Semua kapalmu tenggelam!'
    : shotFeedback || message || 'Menunggu...';

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Status message */}
      <AnimatePresence mode="wait">
        <motion.div
          key={isOver ? `over-${gameState.winner}` : (shotFeedback || message || 'waiting')}
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className="text-center text-lg font-bold text-cute-text"
        >
          {statusBannerText}
        </motion.div>
      </AnimatePresence>

      {/* Setup phase: spectator waiting banner vs player placement controls */}
      {isSetup && isSpectator && (
        <div className="bg-blue-50 border border-secondary/40 rounded-cute px-4 py-3 text-center text-sm font-semibold text-cute-text">
          ⏳ Kedua pemain sedang menempatkan kapal...
        </div>
      )}

      {isSetup && !isSpectator && (
        <div className="text-center space-y-3">
          {!myShipsPlaced && (
            <>
              <div className="flex flex-wrap justify-center gap-2">
                {FLEET.map((f) => {
                  const used = draftShips.some((d) => d.fleetId === f.id);
                  const selected = selectedId === f.id;
                  return (
                    <button
                      key={f.id}
                      onClick={() => { setSelectedId(selected ? null : f.id); setSetupHint(''); }}
                      disabled={used}
                      className={`px-3 py-2 rounded-cute border-2 text-sm font-bold transition-all ${
                        used
                          ? 'border-gray-100 bg-gray-50 text-gray-300 cursor-not-allowed line-through'
                          : selected
                            ? 'border-primary bg-pink-50 text-cute-text shadow-soft'
                            : 'border-gray-200 bg-white text-cute-text hover:border-primary'
                      }`}
                    >
                      {f.label} <span className="text-xs">{'🚢'.repeat(f.size)}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => setOrientation((o) => (o === 'H' ? 'V' : 'H'))} variant="secondary">
                  🔄 Putar: {orientation === 'H' ? 'Horizontal' : 'Vertikal'}
                </Button>
                <Button onClick={resetDraft} variant="ghost" disabled={draftShips.length === 0 || submittingPlacement}>
                  ↩️ Atur Ulang
                </Button>
                <Button onClick={autoPlace} disabled={submittingPlacement}>🎲 Acak</Button>
                <Button onClick={confirmPlacement} disabled={draftShips.length !== 5 || submittingPlacement}>
                  {submittingPlacement ? '⏳ Menempatkan...' : `✅ Konfirmasi (${draftShips.length}/5)`}
                </Button>
              </div>
              {setupHint && (
                <p className="text-xs font-semibold text-primary">{setupHint}</p>
              )}
            </>
          )}
          {myShipsPlaced && (
            <Button onClick={autoPlace} disabled>
              ✅ Kapal sudah ditempatkan
            </Button>
          )}
          {isMySetupTurn && !myShipsPlaced && (
            <p className="text-sm font-semibold text-primary">
              ⏳ Giliranmu: tempatkan kapalmu!
            </p>
          )}
          {enemyShipsPlaced > 0 && !myShipsPlaced && (
            <p className="text-xs text-cute-muted">
              Lawan sudah menempatkan {enemyShipsPlaced} kapal.
            </p>
          )}
        </div>
      )}

      {/* Grids */}
      <div className="flex flex-col md:flex-row gap-8 justify-center">
        {/* Board 1: Player's own grid, or Player 1's fleet in spectator mode */}
        <div className="text-center">
          <h3 className="font-bold text-cute-text mb-2">
            {isSpectator ? (
              <>
                ⚓ Armada {p1Label}
                {p1?.disconnected && (
                  <span className="ml-2 text-xs font-semibold text-amber-600">⚡ Reconnect...</span>
                )}
              </>
            ) : (
              '⭐ Papanmu'
            )}
          </h3>
          <Grid
            grid={previewGrid}
            isOwn={!isSpectator}
            showShips={isSpectator ? isOver : true}
            onCellClick={isSpectator ? undefined : (isDrafting ? handleSetupClick : undefined)}
            lastShot={
              isSpectator
                ? (lastShot?.targetBoard === 'p1' ? lastShot : null)
                : (lastShot && !lastShot.byMe ? lastShot : null)
            }
            disabled={isSpectator ? true : !isDrafting}
          />
          <p className="text-xs text-cute-muted mt-1">
            {isSpectator ? (
              isOver ? 'Armada terungkap' : 'Posisi kapal tersembunyi'
            ) : (
              <>
                Kapal:{' '}
                {myShips.map(s => s.type).join(', ') || (isDrafting ? `${draftShips.length}/5 ditaruh` : 'Belum ada')}
              </>
            )}
          </p>
        </div>

        {/* Board 2: Enemy grid, or Player 2's fleet in spectator mode */}
        <div className="text-center">
          <h3 className="font-bold text-cute-text mb-2">
            {isSpectator ? (
              <>
                ⚓ Armada {p2Label}
                {p2?.disconnected && (
                  <span className="ml-2 text-xs font-semibold text-amber-600">⚡ Reconnect...</span>
                )}
              </>
            ) : (
              <>
                🎯 {opponentLabel}
                {opponent?.disconnected && (
                  <span className="ml-2 text-xs font-semibold text-amber-600">⚡ Reconnect...</span>
                )}
              </>
            )}
          </h3>
          <Grid
            grid={enemyGrid}
            isOwn={false}
            showShips={isSpectator ? isOver : false}
            onCellClick={isSpectator ? undefined : (isMyTurn && !isSetup && !isOver ? fire : undefined)}
            lastShot={
              isSpectator
                ? (lastShot?.targetBoard === 'p2' ? lastShot : null)
                : (lastShot && lastShot.byMe ? lastShot : null)
            }
            disabled={isSpectator ? true : (!isMyTurn || isSetup || isOver)}
          />
          <p className="text-xs text-cute-muted mt-1">
            {isSpectator ? (
              <>Kapal {p2Label} tenggelam: {gameState.enemySunkShips ?? 0}/5</>
            ) : (
              <>
                Kapal lawan tenggelam: {gameState.enemySunkShips ?? 0}/5
                {isMyTurn && !isSetup && !isOver && ' · Klik grid untuk menembak!'}
              </>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
