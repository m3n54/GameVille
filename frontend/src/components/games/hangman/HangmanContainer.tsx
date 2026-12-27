'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Socket } from 'socket.io-client';
import { motion, AnimatePresence } from 'framer-motion';
import HangmanDrawing from './HangmanDrawing';
import type { HangmanState, Player, ServerToClientEvents, ClientToServerEvents } from '@/types';
import { formatPlayerLabel } from '@/lib/turnUtils';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

// Runtime state from server: projected view (word hidden until game over, playerOrder included)
type RuntimeHangmanState = HangmanState & {
  word?: string;
  playerOrder?: string[];
};

interface Props {
  socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  state: HangmanState | null;
  // L-5: stable self id from useRoom (match-by-nickname) — survives websocket
  // reconnects, unlike socket.id which changes on every reconnect.
  myId?: string | null;
  players?: Player[];
  isHost?: boolean;
}

type Lang = 'id' | 'en';

export default function HangmanContainer({
  socket,
  state: initial,
  myId: myIdProp,
  players = [],
  isHost = true,
}: Props) {
  const [gameState, setGameState] = useState<RuntimeHangmanState | null>(
    initial as RuntimeHangmanState | null,
  );

  // Hydrate if initial prop arrives after first mount while gameState is still empty
  useEffect(() => {
    if (initial && !gameState) {
      setGameState(initial as RuntimeHangmanState);
    }
  }, [initial, gameState]);
  const [message, setMessage] = useState('');
  const [flashLetter, setFlashLetter] = useState<{ letter: string; ok: boolean } | null>(null);
  // Fallback turn tracker when server state omits playerOrder
  const [currentPlayerId, setCurrentPlayerId] = useState<string | null>(null);
  const [language, setLanguage] = useState<Lang>('id');
  const [submittingConfig, setSubmittingConfig] = useState(false);
  // H6: tracked timers so unmount clears them (no setState-on-unmount warnings).
  const timersRef = useRef<Set<number>>(new Set());
  const playersRef = useRef<Player[]>(players);
  useEffect(() => {
    playersRef.current = players;
  }, [players]);
  // L-5: prefer the stable prop; the socket.id fallback keeps the container
  // usable standalone (only valid until the first reconnect swaps the id).
  // socket.id is `string | undefined` in socket.io-client 4.8 — normalize to
  // null so identity keeps a single `string | null` shape across containers.
  const myId = myIdProp ?? socket.id ?? null;

  // H6: clear all pending timers on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  const sendConfig = useCallback(() => {
    if (submittingConfig) return;
    setSubmittingConfig(true);
    socket.emit('game:action', { type: 'config', payload: { language } });
  }, [socket, language, submittingConfig]);

  // Reset config submit lock once phase leaves config or server rejects it
  useEffect(() => {
    if (gameState?.phase && gameState.phase !== 'config') {
      setSubmittingConfig(false);
    }
  }, [gameState?.phase]);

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

  // Sync server state
  useEffect(() => {
    if (!socket) return;

    const handleState = (state: unknown) => {
      setGameState(state as RuntimeHangmanState);
    };

    socket.on('game:state', handleState);
    return () => {
      socket.off('game:state', handleState);
    };
  }, [socket]);

  // React to game events — turn changes and guess feedback
  useEffect(() => {
    if (!socket) return;

    const handleAction = (data: unknown) => {
      const action = data as {
        type: string;
        nextPlayerId?: string;
        firstTurn?: string;
        firstTurnId?: string;
        letter?: string;
        message?: string;
      };

      if (action.type === 'turn') {
        setCurrentPlayerId(action.nextPlayerId ?? null);
        if (action.nextPlayerId === myId) {
          setMessage('Giliranmu! Tebak satu huruf');
        } else {
          const nextPlayer = playersRef.current.find((p) => p.id === action.nextPlayerId);
          setMessage(`Giliran ${formatPlayerLabel(nextPlayer, 'pemain lain')}...`);
        }
      } else if (action.type === 'gameStart') {
        setCurrentPlayerId(action.firstTurnId ?? action.firstTurn ?? null);
      } else if (action.type === 'correctGuess' && action.letter) {
        setFlashLetter({ letter: action.letter, ok: true });
        const id = window.setTimeout(() => {
          setFlashLetter(null);
          timersRef.current.delete(id);
        }, 700);
        timersRef.current.add(id);
      } else if (action.type === 'wrongGuess' && action.letter) {
        setFlashLetter({ letter: action.letter, ok: false });
        const id = window.setTimeout(() => {
          setFlashLetter(null);
          timersRef.current.delete(id);
        }, 700);
        timersRef.current.add(id);
      }
    };

    socket.on('game:action', handleAction);

    return () => {
      socket.off('game:action', handleAction);
    };
  }, [socket, myId]);

  const guessLetter = useCallback(
    (letter: string) => {
      if (!gameState) return;
      const already = (gameState.guessedLetters || []).includes(letter);
      if (already) return;
      socket.emit('game:action', { type: 'guess', payload: { letter } });
    },
    [socket, gameState],
  );

  // P2-8: derive active turn authoritatively from state.playerOrder when present,
  // falling back to currentPlayerId only when playerOrder is absent.
  const activeTurnId =
    gameState != null && Array.isArray(gameState.playerOrder)
      ? (gameState.playerOrder[gameState.currentTurn] ?? null)
      : currentPlayerId;
  const isMyTurn = activeTurnId != null && activeTurnId === myId;

  // P2-8: keep latest gameState/isMyTurn/guessLetter in refs so the window
  // keydown listener stays stable across guesses.
  const gameStateRef = useRef(gameState);
  gameStateRef.current = gameState;
  const isMyTurnRef = useRef(isMyTurn);
  isMyTurnRef.current = isMyTurn;
  const guessLetterRef = useRef(guessLetter);
  guessLetterRef.current = guessLetter;

  // Keyboard support — gated on the same turn/game-over checks as the buttons,
  // and ignores modifier shortcuts or typing inside ChatBox/inputs (P1-9).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const latestState = gameStateRef.current;
      if (!latestState || (latestState.phase ?? 'config') === 'config') return;
      if (latestState.winner != null) return;
      if (!isMyTurnRef.current) return;
      const key = e.key.toUpperCase();
      if (ALPHABET.includes(key)) {
        guessLetterRef.current(key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Config phase — host belum pilih bahasa
  if (
    !gameState ||
    (gameState.phase ?? 'config') === 'config' ||
    (gameState.wordLength ?? 0) === 0
  ) {
    if (!isHost) {
      const hostPlayer = players.find((p) => p.isHost);
      return (
        <div className="max-w-md mx-auto bg-white rounded-cute shadow-soft p-8 text-center space-y-4">
          <p className="text-2xl">💀</p>
          <h2 className="text-xl font-bold text-cute-text">Hangman Co-op</h2>
          <p className="text-cute-muted text-sm animate-pulse">
            ⏳ Menunggu {formatPlayerLabel(hostPlayer, 'Host')} memilih bahasa...
          </p>
        </div>
      );
    }

    return (
      <div className="max-w-md mx-auto space-y-6 text-center">
        <p className="text-2xl">💀</p>
        <h2 className="text-xl font-bold text-cute-text">Hangman Co-op</h2>
        <p className="text-cute-muted text-sm">Pilih bahasa kata yang akan ditebak.</p>

        <div className="space-y-2">
          {([
            { value: 'id' as Lang, label: '🇮🇩 Bahasa Indonesia', detail: 'Hewan · Buah · Negara' },
            { value: 'en' as Lang, label: '🇬🇧 English', detail: 'Animal · Fruit · Country' },
          ]).map((opt) => (
            <button
              key={opt.value}
              onClick={() => setLanguage(opt.value)}
              className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl border-2 transition-all ${
                language === opt.value
                  ? 'border-primary bg-pink-50 shadow-soft'
                  : 'border-pink-100 bg-white hover:border-primary'
              }`}
            >
              <span className="font-bold text-cute-text">{opt.label}</span>
              <span className="text-xs text-cute-muted">{opt.detail}</span>
            </button>
          ))}
        </div>

        <motion.button
          type="button"
          whileHover={!submittingConfig ? { scale: 1.03 } : {}}
          whileTap={!submittingConfig ? { scale: 0.97 } : {}}
          onClick={sendConfig}
          disabled={submittingConfig}
          className="w-full bg-pink-500 text-white font-bold py-3 rounded-xl shadow-soft disabled:bg-pink-200 disabled:text-gray-800 disabled:cursor-not-allowed"
        >
          {submittingConfig ? '⏳ Memulai...' : 'Mulai Main'}
        </motion.button>
      </div>
    );
  }

  const isOver = gameState.winner != null;
  const guessedLetters = gameState.guessedLetters || [];
  const correctLetters = gameState.correctLetters || [];
  const word = gameState.word;
  const activeTurnPlayerId = activeTurnId;
  const activeTurnPlayer = players.find((p) => p.id === activeTurnPlayerId);

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {/* Status / Message */}
      <AnimatePresence mode="wait">
        <motion.div
          key={isOver ? `over-${gameState.winner}` : message}
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className="text-center text-lg font-bold text-cute-text"
        >
          {isOver
            ? gameState.winner === 'none'
              ? `😵 Game Over! Kata: ${word ?? '???'}`
              : '🎉 Selamat! Kalian menang! Kata berhasil ditebak!'
            : message || 'Menunggu giliran...'}
        </motion.div>
      </AnimatePresence>

      {/* Category */}
      <div className="text-center">
        <span className="bg-secondary text-white px-4 py-1 rounded-full text-sm font-bold">
          Kategori: {gameState.category ?? ''}
        </span>
      </div>

      {/* Drawing + Word */}
      <div className="flex flex-col md:flex-row items-center justify-center gap-8">
        <HangmanDrawing attemptsLeft={gameState.remainingAttempts ?? 6} maxAttempts={6} />

        <div className="space-y-3">
          {/* Word display */}
          <div className="flex gap-2 flex-wrap justify-center mb-4">
            {correctLetters.map((letter, i) => (
              <motion.div
                key={`${i}-${letter ?? ''}`}
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: 'spring', stiffness: 300, damping: 20 }}
                className="w-10 h-12 border-b-4 border-primary flex items-center justify-center"
              >
                <span className="text-2xl font-bold text-cute-text">{letter || ''}</span>
              </motion.div>
            ))}
          </div>

          {/* Attempts info */}
          <p className="text-center text-cute-muted text-sm">
            Sisa percobaan: {gameState.remainingAttempts ?? 6} / 6
          </p>

          {/* Debug: turn indicator */}
          {!isOver && activeTurnPlayerId != null && (
            <p className="text-center text-xs text-cute-muted">
              Giliran: {isMyTurn ? 'kamu' : formatPlayerLabel(activeTurnPlayer, 'pemain lain')}
            </p>
          )}
        </div>
      </div>

      {/* Keyboard */}
      <div className="flex flex-wrap justify-center gap-1.5 max-w-md mx-auto">
        {ALPHABET.map((letter) => {
          const guessed = guessedLetters.includes(letter);
          const isFlashing = flashLetter?.letter === letter;
          return (
            <motion.button
              key={letter}
              whileHover={!guessed && isMyTurn && !isOver ? { scale: 1.15 } : {}}
              whileTap={!guessed && isMyTurn && !isOver ? { scale: 0.9 } : {}}
              onClick={() => guessLetter(letter)}
              disabled={guessed || !isMyTurn || isOver}
              aria-label={`Tebak huruf ${letter}`}
              className={`w-9 h-9 rounded-lg font-bold text-sm transition-all ${
                isFlashing
                  ? flashLetter?.ok
                    ? 'bg-green-400 text-white'
                    : 'bg-red-400 text-white'
                  : guessed
                    ? 'bg-gray-200 text-gray-400 cursor-not-allowed'
                    : isMyTurn && !isOver
                      ? 'bg-white border-2 border-primary text-cute-text hover:bg-primary hover:text-white shadow-soft cursor-pointer'
                      : 'bg-gray-50 text-gray-300 cursor-not-allowed'
              }`}
            >
              {letter}
            </motion.button>
          );
        })}
      </div>

      {/* Game over reveal */}
      <AnimatePresence>
        {isOver && (
          <motion.div
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            className="text-center"
          >
            {gameState.winner !== 'none' && word && (
              <p className="text-cute-muted">
                Jawabannya: <span className="font-bold text-primary">{word}</span>
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
