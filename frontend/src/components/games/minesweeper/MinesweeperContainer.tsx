'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Socket } from 'socket.io-client';
import { motion, AnimatePresence } from 'framer-motion';
import MinesweeperGrid from './MinesweeperGrid';
import { useGameTurn } from '@/hooks/useGameTurn';
import { formatPlayerLabel } from '@/lib/turnUtils';
import type {
  MinesweeperView,
  MinesweeperDifficulty,
  MinesweeperMode,
  GameAction,
  Player,
  ServerToClientEvents,
  ClientToServerEvents,
} from '@/types';

interface Props {
  socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  state: MinesweeperView | null;
  // L-5: stable self id from useRoom (match-by-nickname) — survives websocket
  // reconnects, unlike socket.id which changes on every reconnect.
  myId?: string | null;
  players?: Player[];
  isHost?: boolean;
}

const DIFFICULTIES: { value: MinesweeperDifficulty; label: string; detail: string }[] = [
  { value: 'mudah', label: 'Mudah', detail: '8×8 · 10 bom' },
  { value: 'sedang', label: 'Sedang', detail: '10×10 · 15 bom' },
  { value: 'sulit', label: 'Sulit', detail: '12×12 · 25 bom' },
  { value: 'ekstrem', label: 'Ekstrem', detail: '14×14 · 40 bom' },
];

const MODES: { value: MinesweeperMode; label: string; detail: string }[] = [
  { value: 'santai', label: 'Santai', detail: '1 aksi per giliran' },
  { value: 'tantangan', label: 'Tantangan', detail: 'Rangkaian selama aman' },
];

export default function MinesweeperContainer({
  socket,
  state: initial,
  myId: myIdProp,
  players = [],
  isHost = true,
}: Props) {
  const [view, setView] = useState<MinesweeperView | null>(
    initial as MinesweeperView | null,
  );

  // Hydrate if initial prop arrives after first mount while view is still empty
  useEffect(() => {
    if (initial && !view) {
      setView(initial);
    }
  }, [initial, view]);
  const [message, setMessage] = useState('');
  // L-5: prefer the stable prop; the socket.id fallback keeps the container
  // usable standalone (only valid until the first reconnect swaps the id).
  // socket.id is `string | undefined` in socket.io-client 4.8 — normalize to
  // null so it fits the `string | null` identity shape used by useGameTurn.
  const myId = myIdProp ?? socket.id ?? null;
  // C7: useGameTurn owns the event-stream fallback when playerOrder is absent.
  const { currentPlayerId } = useGameTurn(socket, myId);
  // P2-8: when view.playerOrder is present, derive active turn authoritatively
  // from state so controls cannot remain unlocked between game:state and turn.
  const activeTurnId =
    view != null && Array.isArray(view.playerOrder)
      ? (view.playerOrder[view.currentTurn] ?? null)
      : currentPlayerId;
  const isMyTurn = activeTurnId != null && activeTurnId === myId;
  const [difficulty, setDifficulty] = useState<MinesweeperDifficulty>('sedang');
  const [mode, setMode] = useState<MinesweeperMode>('santai');
  const [submittingConfig, setSubmittingConfig] = useState(false);
  // Bomb-count config (Step 3): 3-button segmented + conditional inputs.
  const [bombMode, setBombMode] = useState<'fixed' | 'random' | 'custom'>('fixed');
  const [bombRange, setBombRange] = useState<{ min: number; max: number }>({ min: 9, max: 30 });
  const [customBombCount, setCustomBombCount] = useState(15);
  // Tap-to-choose modal (Steps 4-5): mobile-friendly reveal/flag picker.
  const [tapCell, setTapCell] = useState<{ row: number; col: number } | null>(null);
  // H6: tracked timers so unmount clears them (no setState-on-unmount warnings).
  const timersRef = useRef<Set<number>>(new Set());

  // H6: clear all pending timers on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!socket) return;

    const onAction = (data: unknown) => {
      // C7: turn tracking is owned by useGameTurn. Only handle game-specific
      // feedback (revealResult toast) here.
      const action = data as { type?: string; nextPlayerId?: string };
      if (action.type === 'revealResult') {
        const r = data as { result?: string; cells?: unknown[] };
        if (r.result === 'safe') {
          const opened = r.cells?.length ?? 0;
          setMessage(`Aman! ${opened} kotak terbuka`);
          const id = window.setTimeout(() => {
            setMessage('');
            timersRef.current.delete(id);
          }, 2500);
          timersRef.current.add(id);
        } else if (r.result === 'boom') {
          setMessage('💥 BOOM! Tim kalah');
        }
      }
    };

    // Errors surface via the shared GameErrorBanner in /room/[pin] — no local
    // room:error listener is registered here (F7 fix: was duplicating the banner).
    socket.on('game:action', onAction);
    return () => {
      socket.off('game:action', onAction);
    };
  }, [socket]);

  // Sync server state — server sends the projected MinesweeperView
  useEffect(() => {
    if (!socket) return;

    const handleState = (state: unknown) => {
      setView(state as MinesweeperView);
    };

    socket.on('game:state', handleState);
    return () => {
      socket.off('game:state', handleState);
    };
  }, [socket]);

  // Win banner — overrides transient messages once server confirms
  useEffect(() => {
    if (view?.winner === 'team') {
      setMessage('🎉 Bersih! Tim menang!');
    } else if (view?.winner === 'none') {
      setMessage('💥 BOOM! Tim kalah');
    }
  }, [view?.winner]);

  // TT-modal-close: close the tap modal whenever the turn leaves us — covers
  // WS-D synthetic pass, opponent exit (H3 grace), and network blips. Without
  // this the modal stays open with buttons that would be silently rejected by
  // the engine (`room:error` event-only, no toast feedback in this container).
  useEffect(() => {
    if (!isMyTurn) setTapCell(null);
  }, [isMyTurn]);

  const sendAction = useCallback(
    (action: GameAction) => {
      socket.emit('game:action', action);
    },
    [socket],
  );

  const handleReveal = useCallback(
    (row: number, col: number) => {
      sendAction({ type: 'reveal', payload: { row, col } });
    },
    [sendAction],
  );

  const handleToggleFlag = useCallback(
    (row: number, col: number) => {
      sendAction({ type: 'toggleFlag', payload: { row, col } });
    },
    [sendAction],
  );

  const handleConfig = useCallback(() => {
    if (submittingConfig) return;
    setSubmittingConfig(true);
    sendAction({
      type: 'config',
      payload: { difficulty, mode, bombMode, bombRange, customBombCount },
    });
  }, [sendAction, difficulty, mode, bombMode, bombRange, customBombCount, submittingConfig]);

  // Reset config submit lock when phase leaves config or server rejects config
  useEffect(() => {
    if (view?.phase && view.phase !== 'config') {
      setSubmittingConfig(false);
    }
  }, [view?.phase]);

  useEffect(() => {
    if (!socket) return;
    const handleRoomError = () => {
      setSubmittingConfig(false);
    };
    socket.on('room:error', handleRoomError);
    return () => {
      socket.off('room:error', handleRoomError);
    };
  }, [socket]);

  // Steps 4-5: tap-to-choose modal handlers.
  // Grid calls onCellTap for any left-click on a non-revealed cell while
  // it's the player's turn. We open a modal letting them pick reveal vs
  // flag — mobile-friendly replacement for the desktop right-click flow.
  const onCellTap = useCallback(
    (row: number, col: number) => {
      if (!isMyTurn) return;
      if (!view || view.phase !== 'playing') return;
      const cell = view.cells?.[row]?.[col];
      if (!cell || cell.state === 'revealed') return;
      setTapCell({ row, col });
    },
    [isMyTurn, view],
  );

  const handleTapChoice = useCallback(
    (choice: 'reveal' | 'flag') => {
      if (!tapCell) return;
      // TT-modal-close (audit H-3): defensive — if the turn flipped between tap
      // and click (synthetic pass, network blip, opponent left), the engine
      // would reject the action with a silent error event and the modal would
      // stay stuck. Close it instead of sending a doomed action.
      if (!isMyTurn) { setTapCell(null); return; }
      if (choice === 'reveal') {
        sendAction({ type: 'reveal', payload: { row: tapCell.row, col: tapCell.col } });
      } else {
        sendAction({ type: 'toggleFlag', payload: { row: tapCell.row, col: tapCell.col } });
      }
      setTapCell(null);
    },
    [tapCell, isMyTurn, sendAction],
  );

  // === Config phase — server starts in phase 'config' with empty cells ===
  // S3: decide on `phase` ONLY. Pre-C6 the grid was generated at config time,
  // so "cells empty" meant "still configuring" — but since C6 the grid is
  // legitimately empty until the first reveal, and the old
  // `cells.length === 0` clause kept the config UI on screen forever even
  // after the server had accepted the board.
  if (!view || view.phase === 'config') {
    if (!isHost) {
      const hostPlayer = players.find((p) => p.isHost);
      return (
        <div className="max-w-md mx-auto bg-white rounded-cute shadow-soft p-8 text-center space-y-4">
          <p className="text-2xl">💣</p>
          <h2 className="text-xl font-bold text-cute-text">Minesweeper Co-op</h2>
          <p className="text-cute-muted text-sm animate-pulse">
            ⏳ Menunggu {formatPlayerLabel(hostPlayer, 'Host')} mengatur papan...
          </p>
        </div>
      );
    }

    return (
      <div className="max-w-md mx-auto space-y-6 text-center">
        <p className="text-2xl">💣</p>
        <h2 className="text-xl font-bold text-cute-text">Minesweeper Co-op</h2>
        <p className="text-cute-muted text-sm">
          Pilih kesulitan dan mode giliran, lalu mulai papan.
        </p>

        <div className="space-y-2 text-left">
          <p className="text-sm font-bold text-cute-text">Kesulitan</p>
          {DIFFICULTIES.map((d) => (
            <button
              key={d.value}
              onClick={() => setDifficulty(d.value)}
              className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl border-2 transition-all ${
                difficulty === d.value
                  ? 'border-primary bg-pink-50 shadow-soft'
                  : 'border-pink-100 bg-white hover:border-primary'
              }`}
            >
              <span className="font-bold text-cute-text">{d.label}</span>
              <span className="text-xs text-cute-muted">{d.detail}</span>
            </button>
          ))}
        </div>

        <div className="space-y-2 text-left">
          <p className="text-sm font-bold text-cute-text">Mode Giliran</p>
          {MODES.map((m) => (
            <button
              key={m.value}
              onClick={() => setMode(m.value)}
              className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl border-2 transition-all ${
                mode === m.value
                  ? 'border-primary bg-pink-50 shadow-soft'
                  : 'border-pink-100 bg-white hover:border-primary'
              }`}
            >
              <span className="font-bold text-cute-text">{m.label}</span>
              <span className="text-xs text-cute-muted">{m.detail}</span>
            </button>
          ))}
        </div>

        {/* Bomb count — 3-button segmented + conditional inputs */}
        <div className="space-y-2 text-left">
          <p className="text-sm font-bold text-cute-text">Jumlah Bom</p>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { value: 'fixed', label: 'Tetap' },
                { value: 'random', label: 'Acak' },
                { value: 'custom', label: 'Kustom' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                onClick={() => setBombMode(opt.value)}
                className={`px-3 py-2 rounded-xl border-2 text-sm font-bold transition-all ${
                  bombMode === opt.value
                    ? 'border-primary bg-pink-50 text-cute-text shadow-soft'
                    : 'border-pink-100 bg-white text-cute-muted hover:border-primary'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {bombMode === 'random' && (
            <div className="grid grid-cols-2 gap-2 pt-1">
              <label className="text-xs text-cute-muted">
                Min
                <input
                  type="number"
                  min={9}
                  value={bombRange.min}
                  onChange={(e) =>
                    setBombRange((r) => ({ ...r, min: Number(e.target.value) || 0 }))
                  }
                  className="mt-1 w-full px-3 py-2 bg-white border-2 border-pink-200 rounded-cute text-cute-text focus:outline-none focus:border-primary"
                />
              </label>
              <label className="text-xs text-cute-muted">
                Max
                <input
                  type="number"
                  min={9}
                  value={bombRange.max}
                  onChange={(e) =>
                    setBombRange((r) => ({ ...r, max: Number(e.target.value) || 0 }))
                  }
                  className="mt-1 w-full px-3 py-2 bg-white border-2 border-pink-200 rounded-cute text-cute-text focus:outline-none focus:border-primary"
                />
              </label>
            </div>
          )}

          {bombMode === 'custom' && (
            <label className="block text-xs text-cute-muted pt-1">
              Jumlah
              <input
                type="number"
                min={9}
                value={customBombCount}
                onChange={(e) => setCustomBombCount(Number(e.target.value) || 0)}
                className="mt-1 w-full px-3 py-2 bg-white border-2 border-pink-200 rounded-cute text-cute-text focus:outline-none focus:border-primary"
              />
            </label>
          )}
        </div>

        <motion.button
          type="button"
          whileHover={!submittingConfig ? { scale: 1.03 } : {}}
          whileTap={!submittingConfig ? { scale: 0.97 } : {}}
          onClick={handleConfig}
          disabled={submittingConfig}
          className="w-full bg-pink-500 text-white font-bold py-3 rounded-xl shadow-soft disabled:bg-pink-200 disabled:text-gray-800 disabled:cursor-not-allowed"
        >
          {submittingConfig ? '⏳ Menyiapkan papan...' : 'Mulai Papan'}
        </motion.button>
      </div>
    );
  }

  // C7: isMyTurn is computed above (useGameTurn event stream OR the T1
  // snapshot-derived backstop) — it is needed by the callbacks below, which
  // are defined before the config early-return.
  const isOver = view.winner != null;
  const activePlayerId = activeTurnId;
  const activePlayer = players.find((p) => p.id === activePlayerId);

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      {/* Scoreboard */}
      <div className="flex flex-wrap items-center justify-center gap-3">
        <span className="bg-white px-4 py-1.5 rounded-full text-sm font-bold text-cute-text shadow-soft">
          💣 {Math.max(0, (view.bombCount ?? 0) - (view.flagsUsed ?? 0))}
        </span>
        {!isOver && (
          <span
            className={`px-4 py-1.5 rounded-full text-sm font-bold shadow-soft ${
              isMyTurn ? 'bg-success text-cute-text' : 'bg-gray-200 text-gray-500'
            }`}
          >
            {isMyTurn ? 'Giliranmu!' : `Giliran ${formatPlayerLabel(activePlayer, 'rekan tim')}`}
          </span>
        )}
        <span
          className={`px-4 py-1.5 rounded-full text-sm font-bold text-white shadow-soft ${
            view.mode === 'santai' ? 'bg-secondary' : 'bg-primary'
          }`}
        >
          {view.mode === 'santai' ? 'Santai' : 'Tantangan'}
        </span>
        {view.mode === 'tantangan' && view.chainActive && !isOver && (
          <span className="bg-accent px-4 py-1.5 rounded-full text-sm font-bold text-cute-text shadow-soft">
            🔥 Rangkaian aktif
          </span>
        )}
      </div>

      {/* Message banner */}
      <AnimatePresence mode="wait">
        <motion.div
          key={isOver ? `over-${view.winner}` : message || 'idle'}
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className="text-center text-lg font-bold text-cute-text min-h-[1.75rem]"
        >
          {isOver
            ? view.winner === 'none'
              ? '💥 BOOM! Tim kalah'
              : '🎉 Bersih! Tim menang!'
            : message || 'Menunggu giliran...'}
        </motion.div>
      </AnimatePresence>

      {/* Grid */}
      <div className="flex justify-center overflow-x-auto">
        <MinesweeperGrid
          view={view}
          myTurn={isMyTurn}
          onCellTap={onCellTap}
          onReveal={handleReveal}
          onToggleFlag={handleToggleFlag}
        />
      </div>

      {/* Tap-to-choose modal (mobile-friendly flag/reveal picker) */}
      <AnimatePresence>
        {tapCell && (() => {
          const tappedCell = view?.cells?.[tapCell.row]?.[tapCell.col];
          const isFlagged = tappedCell?.state === 'flagged';
          return (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
            onClick={() => setTapCell(null)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              className="bg-white rounded-2xl p-6 shadow-2xl max-w-sm mx-4 w-full"
              onClick={(e) => e.stopPropagation()}
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9, y: 20 }}
            >
              <h3 className="font-bold text-lg mb-4 text-center text-cute-text">
                Kotak ({tapCell.row + 1}, {tapCell.col + 1})
              </h3>
              <div className="flex flex-col gap-3">
                {isFlagged ? (
                  <>
                    <button
                      onClick={() => handleTapChoice('flag')}
                      className="w-full bg-secondary text-white font-bold py-3 rounded-xl shadow-soft hover:bg-blue-300 active:bg-blue-400 transition-all"
                    >
                      🚩 Lepas Bendera
                    </button>
                    <button
                      onClick={() => setTapCell(null)}
                      className="w-full bg-transparent text-cute-text font-bold py-2 rounded-xl hover:bg-pink-50 transition-all"
                    >
                      Batal
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => handleTapChoice('reveal')}
                      className="w-full bg-primary text-white font-bold py-3 rounded-xl shadow-soft hover:bg-pink-400 active:bg-pink-500 transition-all"
                    >
                      ⛏️ Buka Kotak
                    </button>
                    <button
                      onClick={() => handleTapChoice('flag')}
                      className="w-full bg-secondary text-white font-bold py-3 rounded-xl shadow-soft hover:bg-blue-300 active:bg-blue-400 transition-all"
                    >
                      🚩 Tandai Bendera
                    </button>
                    <button
                      onClick={() => setTapCell(null)}
                      className="w-full bg-transparent text-cute-text font-bold py-2 rounded-xl hover:bg-pink-50 transition-all"
                    >
                      Batal
                    </button>
                  </>
                )}
              </div>
            </motion.div>
          </motion.div>
        );
        })()}
      </AnimatePresence>

      <p className="text-center text-xs text-cute-muted">
        Klik kiri: pilih aksi · Klik kanan: bendera
      </p>

      {/* Pass button — tantangan mode only */}
      {view.mode === 'tantangan' && !isOver && (
        <div className="flex justify-center">
          <motion.button
            whileHover={isMyTurn ? { scale: 1.03 } : {}}
            whileTap={isMyTurn ? { scale: 0.97 } : {}}
            onClick={() => sendAction({ type: 'pass' })}
            disabled={!isMyTurn}
            className={`px-6 py-2 rounded-xl font-bold text-sm shadow-soft ${
              isMyTurn
                ? 'bg-white border-2 border-primary text-primary cursor-pointer'
                : 'bg-gray-100 text-gray-300 cursor-not-allowed'
            }`}
          >
            Lewati Giliran
          </motion.button>
        </div>
      )}
    </div>
  );
}
