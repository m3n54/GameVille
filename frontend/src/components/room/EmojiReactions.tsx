'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Socket } from 'socket.io-client';
import type { ServerToClientEvents, ClientToServerEvents } from '@/types';
import { motion, AnimatePresence } from 'framer-motion';

interface EmojiReactionsProps {
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
}

const QUICK_EMOJIS = ['😄', '🎉', '🔥', '😂', '😱', '🙌', '💪', '🥳'];
const MAX_FLOATING = 15;
const SEND_COOLDOWN_MS = 200;

interface FloatingEmoji {
  id: string;
  emoji: string;
  timestamp: number;
  offsetX: number;
}

export default function EmojiReactions({ socket }: EmojiReactionsProps) {
  const [floating, setFloating] = useState<FloatingEmoji[]>([]);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const lastSentRef = useRef(0);
  const offsetSeqRef = useRef(0);

  const pushFloating = useCallback((emoji: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    const slot = offsetSeqRef.current++ % 5;
    const offsetX = (slot - 2) * 14;
    setFloating((prev) => {
      const next = [...prev, { id, emoji, timestamp: Date.now(), offsetX }];
      return next.length > MAX_FLOATING ? next.slice(next.length - MAX_FLOATING) : next;
    });
    const t = setTimeout(() => {
      setFloating((prev) => prev.filter((e) => e.id !== id));
      timersRef.current.delete(t);
    }, 2000);
    timersRef.current.add(t);
  }, []);

  useEffect(() => {
    if (!socket) return;
    const handler = (data: { nickname: string; emoji: string }) => {
      pushFloating(data.emoji);
    };
    socket.on('reaction:received', handler);
    return () => {
      socket.off('reaction:received', handler);
    };
  }, [socket, pushFloating]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  const sendReaction = useCallback((emoji: string) => {
    if (!socket) return;
    const now = Date.now();
    if (now - lastSentRef.current < SEND_COOLDOWN_MS) return;
    lastSentRef.current = now;
    socket.emit('reaction:send', { emoji });
    pushFloating(emoji);
  }, [socket, pushFloating]);

  return (
    <div className="relative">
      <div className="flex gap-1 flex-wrap">
        {QUICK_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            onClick={() => sendReaction(emoji)}
            className="text-xl hover:scale-125 transition-transform p-1"
          >
            {emoji}
          </button>
        ))}
      </div>
      <div className="absolute bottom-full left-0 flex gap-2 pointer-events-none">
        <AnimatePresence>
          {floating.map((f) => (
            <motion.span
              key={f.id}
              initial={{ y: 0, opacity: 1, x: f.offsetX }}
              animate={{ y: -60, opacity: 0, x: f.offsetX }}
              exit={{ opacity: 0 }}
              transition={{ duration: 2 }}
              className="text-2xl"
            >
              {f.emoji}
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
