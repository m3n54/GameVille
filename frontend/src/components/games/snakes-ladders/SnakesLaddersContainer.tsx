'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Socket } from 'socket.io-client';
import { motion, AnimatePresence } from 'framer-motion';
import Board2D from './Board2D';
import Dice2D from './Dice2D';
import SoundFx from './SoundFx';
import Confetti from './Confetti';
import { SLIDE_MAX_MS } from './usePawnAnim';
import { buildSegments } from './paths';
import type { Segment } from './types';
import type { SnakesLaddersState, Player, ServerToClientEvents, ClientToServerEvents } from '@/types';
import { formatPlayerLabel } from '@/lib/turnUtils';

interface Props {
  socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  state: SnakesLaddersState | null;
  // L-5: stable self id from useRoom (match-by-nickname) — survives websocket
  // reconnects, unlike socket.id which changes on every reconnect.
  myId?: string | null;
  players?: Player[];
}

// Server-emitted `game:action` payloads (event.data shape, not the client GameAction union).
// See server/src/games/snakes-ladders.ts + server/src/index.ts:309-313 — `turnChange`
// is rewritten to `turn` on the wire.
type ServerGameAction =
  | {
      type: 'diceResult';
      playerId: string;
      value: number;
      fromPosition?: number;
      newPosition: number;
      snakeHit: [number, number] | null;
      ladderHit: [number, number] | null;
    }
  | { type: 'turn'; nextPlayerId?: string; message?: string }
  | { type: 'turnChange'; nextPlayerId?: string; message?: string };

const dispatchSfx = (kind: 'roll' | 'hop' | 'snake' | 'ladder' | 'win') => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('gameville:sfx', { detail: kind }));
};

export default function SnakesLaddersContainer({
  socket,
  state: initial,
  myId: myIdProp,
  players: roomPlayers = [],
}: Props) {
  const [gameState, setGameState] = useState<SnakesLaddersState | null>(initial);

  // Hydrate if initial prop arrives after first mount while gameState is still empty
  useEffect(() => {
    if (initial && !gameState) {
      setGameState(initial);
    }
  }, [initial, gameState]);
  const [rolling, setRolling] = useState(false);
  const [message, setMessage] = useState('');
  const [glow, setGlow] = useState<{ tile: number; kind: 'snake' | 'ladder' } | null>(null);
  // Per-player animation segments, indexed by player id and tagged with a
  // monotonic nonce so same-tile bounces still animate and stale segments are
  // cleared on completion and never replayed.
  const [segments, setSegments] = useState<
    Record<string, { nonce: number; segments: Segment[] } | undefined>
  >({});
  const segmentNonceRef = useRef(0);
  const activeAnimNonceRef = useRef<number | null>(null);
  const glowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guard against win SFX replay on tab remount (isMyWin is true on first render
  // after refresh of a finished game; we want it to fire once per actual win).
  const hasPlayedWinRef = useRef(false);
  // H3: ref to current players list so the diceResult handler can read the
  // pre-roll position without depending on gameState.players (which re-binds
  // the listener on every broadcast = 60+ cycles per game).
  const playersRef = useRef<SnakesLaddersState['players']>([]);
  const roomPlayersRef = useRef<Player[]>(roomPlayers);
  useEffect(() => {
    roomPlayersRef.current = roomPlayers;
  }, [roomPlayers]);
  // L-5: prefer the stable prop; the socket.id fallback keeps the container
  // usable standalone (only valid until the first reconnect swaps the id).
  // socket.id is `string | undefined` in socket.io-client 4.8 — normalize to
  // null so identity keeps a single `string | null` shape across containers.
  const myId = myIdProp ?? socket.id ?? null;
  const myIdRef = useRef<string | null>(myId);
  useEffect(() => {
    myIdRef.current = myId;
  }, [myId]);
  const animTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [animating, setAnimating] = useState(false);

  // Keep playersRef in sync with latest state — fallback if fromPosition is absent.
  useEffect(() => {
    playersRef.current = gameState?.players ?? [];
  }, [gameState?.players]);

  useEffect(() => {
    if (!socket) return;

    const handleState = (state: unknown) => {
      setGameState(state as SnakesLaddersState);
      setRolling(false);
    };

    const handleAction = (data: unknown) => {
      const action = data as ServerGameAction;
      const selfId = myIdRef.current;
      if (action.type === 'turn' || action.type === 'turnChange') {
        const nextId = action.nextPlayerId;
        if (nextId === selfId) {
          setMessage('Giliranmu! Lempar dadu! 🎲');
        } else {
          const nextPlayer = roomPlayersRef.current.find((p) => p.id === nextId);
          setMessage(`Menunggu giliran ${formatPlayerLabel(nextPlayer, 'pemain lain')}...`);
        }
        return;
      }
      if (action.type === 'diceResult') {
        if (action.playerId === selfId) {
          dispatchSfx('roll');
        }
        if (action.snakeHit) {
          const [head] = action.snakeHit;
          setGlow({ tile: head, kind: 'snake' });
          dispatchSfx('snake');
        } else if (action.ladderHit) {
          const [bottom] = action.ladderHit;
          setGlow({ tile: bottom, kind: 'ladder' });
          dispatchSfx('ladder');
        }
        const from =
          typeof action.fromPosition === 'number'
            ? action.fromPosition
            : (playersRef.current ?? []).find((p) => p.id === action.playerId)?.position ?? 0;
        const nextNonce = ++segmentNonceRef.current;
        activeAnimNonceRef.current = nextNonce;
        setSegments((prev) => ({
          ...prev,
          [action.playerId]: {
            nonce: nextNonce,
            segments: buildSegments(
              from,
              action.newPosition,
              action.snakeHit,
              action.ladderHit,
              action.value,
            ),
          },
        }));
        if (animTimerRef.current) clearTimeout(animTimerRef.current);
        setAnimating(true);
        // Safety fallback in case Board2D onComplete never fires (e.g., player removed mid-flight)
        animTimerRef.current = setTimeout(() => { setAnimating(false); animTimerRef.current = null; }, SLIDE_MAX_MS);
        if (glowTimerRef.current) clearTimeout(glowTimerRef.current);
        glowTimerRef.current = setTimeout(() => setGlow(null), SLIDE_MAX_MS);
      }
    };

    socket.on('game:state', handleState);
    socket.on('game:action', handleAction);

    return () => {
      socket.off('game:state', handleState);
      socket.off('game:action', handleAction);
      if (glowTimerRef.current) clearTimeout(glowTimerRef.current);
      if (animTimerRef.current) { clearTimeout(animTimerRef.current); animTimerRef.current = null; }
      setAnimating(false);
      setGlow(null);
    };
  }, [socket]);

  // Confetti + win SFX fire on game over. The ref ensures a single fire per
  // actual win — refreshing the tab after winning would otherwise replay the
  // sound because isMyWin is true on first render.
  const isGameOver = gameState?.winner != null;
  const isMyWin = isGameOver && gameState?.winner === myId;
  useEffect(() => {
    if (isMyWin && !hasPlayedWinRef.current) {
      hasPlayedWinRef.current = true;
      dispatchSfx('win');
    }
    if (!isMyWin && hasPlayedWinRef.current) {
      // Reset for the next game's potential win.
      hasPlayedWinRef.current = false;
    }
  }, [isMyWin]);

  const rollDice = useCallback(() => {
    if (rolling) return;
    setRolling(true);
    setMessage('Melempar dadu...');
    socket.emit('game:action', { type: 'roll' });
  }, [socket, rolling]);

  // L-1: rollDice() sets an optimistic `rolling` lock that only the
  // game:state handler used to release. If the server rejects the roll
  // (room:error — e.g. an engine error) the dice stayed locked until some
  // other player's next broadcast. The lock must fail safe on rejection;
  // game:state remains the single "roll succeeded" signal.
  useEffect(() => {
    if (!socket) return;
    const handleRoomError = () => {
      setRolling(false);
    };
    socket.on('room:error', handleRoomError);
    return () => {
      // F8: off() by named handler — never off(eventName) on this singleton.
      socket.off('room:error', handleRoomError);
    };
  }, [socket]);

  // Defensive: during mid-game recovery the state may be partial — players could be
  // undefined/empty while currentTurn points past the end. Guard every indexed access.
  // Memoized so the useMemo for boardPlayers (line 129) doesn't invalidate on every render.
  const players = useMemo(() => gameState?.players ?? [], [gameState]);
  const safeCurrentTurn = typeof gameState?.currentTurn === 'number' ? gameState.currentTurn : -1;
  const currentPlayer = players[safeCurrentTurn] ?? null;
  const isMyTurn = !!currentPlayer && currentPlayer.id === myId;

  // Stabilize snakes & ladders references by serialized key so memo(Board2D)
  // is not defeated when server broadcasts fresh arrays on every dice roll.
  const snakesKey = gameState?.snakes ? JSON.stringify(gameState.snakes) : '';
  const snakes = useMemo<[number, number][]>(
    () => (snakesKey ? (JSON.parse(snakesKey) as [number, number][]) : []),
    [snakesKey],
  );
  const laddersKey = gameState?.ladders ? JSON.stringify(gameState.ladders) : '';
  const ladders = useMemo<[number, number][]>(
    () => (laddersKey ? (JSON.parse(laddersKey) as [number, number][]) : []),
    [laddersKey],
  );

  const boardPlayers = useMemo(
    () => players.map((p) => ({
      id: p.id,
      position: p.position,
      color: p.color,
      segments: segments[p.id]?.segments,
      segmentNonce: segments[p.id]?.nonce,
    })),
    [players, segments],
  );

  // P2-6: clear completed segments and release animating immediately when
  // Board2D finishes a pawn's traversal (animTimerRef remains as safety fallback).
  const handleAnimComplete = useCallback((playerId: string, completedNonce?: number) => {
    setSegments((prev) => {
      const entry = prev[playerId];
      if (!entry) return prev;
      if (completedNonce !== undefined && entry.nonce !== completedNonce) return prev;
      const next = { ...prev };
      delete next[playerId];
      return next;
    });
    if (completedNonce === undefined || completedNonce === activeAnimNonceRef.current) {
      if (animTimerRef.current) {
        clearTimeout(animTimerRef.current);
        animTimerRef.current = null;
      }
      setAnimating(false);
    }
  }, []);

  // Per-tile SFX — fired by usePawnAnim on every hop boundary. We only
  // dispatch the per-hop 'hop' SFX for the rolling player; world SFX
  // (roll/snake/ladder/win) are dispatched in handleAction above.
  const handleTileEnter = useCallback(
    (playerId: string, tile: number, kind: 'walk' | 'sliding') => {
      if (kind === 'walk' && playerId === myId) {
        dispatchSfx('hop');
      }
      void tile;
    },
    [myId],
  );

  if (!gameState) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-cute-muted text-xl">Memuat papan...</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Score board */}
      <div className="flex justify-center gap-4 flex-wrap">
        {players.map((p, i) => {
          const rp = roomPlayers.find((r) => r.id === p.id);
          const isMe = p.id === myId;
          return (
            <div
              key={p.id}
              className={`px-4 py-2 rounded-cute border-2 transition-all ${
                i === safeCurrentTurn ? 'border-primary bg-pink-50 shadow-soft scale-105' : 'border-gray-100 bg-white'
              }`}
              style={{ borderColor: i === safeCurrentTurn ? p.color : undefined }}
            >
              <p className="font-bold text-sm" style={{ color: p.color }}>
                {rp ? `${rp.emoji} ${rp.nickname}${isMe ? ' (Kamu)' : ''}` : isMe ? 'Kamu' : `Pemain ${i + 1}`}
              </p>
              <p className="text-xs text-cute-muted">
                Tile: {p.position + 1}
                {rp?.disconnected && (
                  <span className="ml-1.5 text-amber-600 font-semibold">⚡ Reconnect...</span>
                )}
              </p>
            </div>
          );
        })}
      </div>

      {/* Message */}
      <AnimatePresence>
        {message && (
          <motion.div
            key="game-message"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="text-center text-lg font-bold text-cute-text bg-white py-2 px-4 rounded-cute shadow-soft"
          >
            {isGameOver ? `🎉 ${isMyWin ? 'Kamu Menang!' : 'Game Selesai!'}` : message}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 2D Board */}
      <Board2D
        players={boardPlayers}
        snakes={snakes}
        ladders={ladders}
        glowTile={glow}
        onComplete={handleAnimComplete}
        onTileEnter={handleTileEnter}
      />

      {/* Dice (LD-1: Dice2D with an instant face + pop; animating gates the
          button while ANY pawn (own or rival) is mid-flight — purely UX queueing). */}
      <div className="flex justify-center">
        <Dice2D
          value={gameState.diceValue}
          rolling={rolling}
          onRoll={rollDice}
          disabled={!isMyTurn || rolling || animating || isGameOver}
        />
      </div>

      <Confetti trigger={isMyWin} />
      <SoundFx />
    </div>
  );
}
