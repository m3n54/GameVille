'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { motion } from 'framer-motion';
import type {
  ClientToServerEvents,
  JuraganCard,
  ServerToClientEvents,
} from '@/types';
import Button from '@/components/ui/Button';
import GameCard from './GameCard';

const MAX_HAND_SIZE = 7;

export interface DiscardModalProps {
  socket?: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  hand: readonly JuraganCard[];
  onDiscard: (cardIds: string[]) => void;
}

export default function DiscardModal({ socket, hand, onDiscard }: DiscardModalProps) {
  const excess = Math.max(0, hand.length - MAX_HAND_SIZE);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const handIdSet = useMemo(() => new Set(hand.map((c) => c.id)), [hand]);

  // Reset or prune selections and submit lock whenever the hand shrinks/changes
  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => handIdSet.has(id)).slice(0, excess));
    setSubmitting(false);
  }, [handIdSet, excess]);

  // Release submit lock if server rejects the discard with room:error
  useEffect(() => {
    if (!socket) return;
    const handleRoomError = () => {
      setSubmitting(false);
    };
    socket.on('room:error', handleRoomError);
    return () => {
      socket.off('room:error', handleRoomError);
    };
  }, [socket]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const toggleCard = (cardId: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(cardId)) {
        return prev.filter((id) => id !== cardId);
      }
      if (prev.length >= excess) {
        return prev;
      }
      return [...prev, cardId];
    });
  };

  if (excess <= 0) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="jk-discard-modal-title"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-cute bg-white border-2 border-pink-200 shadow-xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-pink-100">
          <div>
            <h2
              id="jk-discard-modal-title"
              className="text-lg font-extrabold text-cute-text"
            >
              🗑️ Buang Kelebihan Kartu
            </h2>
            <p className="text-xs font-semibold text-cute-muted">
              Maksimal 7 kartu di tangan saat giliran berakhir. Pilih{' '}
              <strong className="text-pink-700">{excess} kartu</strong> untuk dibuang ke
              tumpukan buangan.
            </p>
          </div>
          <span
            className={`px-3 py-1.5 rounded-full text-xs font-black border ${
              selectedIds.length === excess
                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                : 'bg-pink-50 text-pink-800 border-pink-200'
            }`}
          >
            Dipilih: {selectedIds.length} / {excess}
          </span>
        </div>

        <div className="flex flex-wrap justify-center gap-2.5 py-1">
          {hand.map((card) => {
            const isSelected = selectedSet.has(card.id);
            const atLimit = !isSelected && selectedIds.length >= excess;
            return (
              <GameCard
                key={card.id}
                card={card}
                size="normal"
                selected={isSelected}
                disabled={atLimit}
                badgeText={isSelected ? 'Akan Dibuang' : undefined}
                onClick={() => toggleCard(card.id)}
              />
            );
          })}
        </div>

        <div className="pt-2 border-t border-pink-100 flex justify-end gap-2">
          {selectedIds.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedIds([])}
            >
              Reset
            </Button>
          )}
          <Button
            disabled={selectedIds.length !== excess || submitting}
            onClick={() => {
              if (submitting) return;
              setSubmitting(true);
              onDiscard(selectedIds);
            }}
            className="w-full sm:w-auto"
          >
            🗑️ Buang {selectedIds.length} Kartu
          </Button>
        </div>
      </motion.div>
    </div>
  );
}
