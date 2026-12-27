'use client';

import { motion } from 'framer-motion';
import type { Player } from '@/types';

interface PlayerCardProps {
  player: Player;
  isMe: boolean;
  canRemove?: boolean;
  onRemove?: () => void;
}

export default function PlayerCard({ player, isMe, canRemove = false, onRemove }: PlayerCardProps) {
  return (
    <motion.div
      initial={{ scale: 0 }}
      animate={{ scale: 1 }}
      transition={{ type: 'spring', stiffness: 200, damping: 12 }}
      className={`flex items-center gap-3 p-3 rounded-cute border-2 transition-all ${
        isMe ? 'border-primary bg-pink-50' : 'border-gray-100 bg-white'
      }`}
    >
      <span className="text-3xl">{player.emoji}</span>
      <div className="flex-1">
        <p className="font-bold text-cute-text">
          {player.nickname}
          {isMe && ' (Kamu)'}
          {player.isHost && ' 👑'}
          {player.isBot && (
            <span className="bg-indigo-100 text-indigo-700 text-[10px] font-extrabold px-1.5 py-0.5 rounded-full ml-1.5 align-middle">
              BOT
            </span>
          )}
        </p>
        <div className="flex items-center gap-2 mt-1">
          <div
            className="w-4 h-4 rounded-full"
            style={{ backgroundColor: player.color }}
          />
          <span className={`text-xs font-semibold ${player.isReady ? 'text-green-500' : 'text-cute-muted'}`}>
            {player.isReady ? 'Siap!' : 'Belum siap'}
          </span>
          {/* R1 (audit H-3): mid-game disconnect inside its grace window — the
              seat is kept, the server is waiting for this player to return. */}
          {player.disconnected && (
            <span className="text-xs font-semibold text-amber-500 animate-pulse">
              menyambung ulang…
            </span>
          )}
        </div>
      </div>
      {canRemove && player.isBot && onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Hapus ${player.nickname}`}
          title="Hapus Bot"
          className="w-11 h-11 rounded-full flex items-center justify-center text-sm font-bold text-gray-500 hover:text-red-500 hover:bg-red-50 transition-colors shrink-0"
        >
          ✕
        </button>
      )}
    </motion.div>
  );
}
