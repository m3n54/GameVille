'use client';
import { memo, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

interface Props { trigger: boolean; }

const COLORS = ['#FF9BB5', '#A8D8EA', '#FFD3B6', '#B5EAD7', '#FFE66D', '#C490E4'];

interface Piece {
  id: number;
  x: number;
  color: string;
  rot: number;
  duration: number;
}

function Confetti({ trigger }: Props) {
  const [pieces, setPieces] = useState<Piece[]>([]);
  useEffect(() => {
    if (!trigger) {
      setPieces([]);
      return;
    }
    const ps = Array.from({ length: 40 }, (_, i) => ({
      id: i,
      x: Math.random() * 100,
      color: COLORS[Math.floor(Math.random() * COLORS.length)] ?? '#FF9BB5',
      rot: Math.random() * 360,
      duration: 2 + Math.random(),
    }));
    setPieces(ps);
    const t = setTimeout(() => setPieces([]), 3500);
    return () => clearTimeout(t);
  }, [trigger]);

  return (
    <div className="pointer-events-none fixed inset-0 z-40 overflow-hidden">
      <AnimatePresence>
        {pieces.map((p) => (
          <motion.span
            key={p.id}
            initial={{ y: -20, x: `${p.x}vw`, rotate: 0, opacity: 1 }}
            animate={{ y: '110vh', rotate: p.rot, opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: p.duration, ease: 'easeIn' }}
            className="absolute top-0 w-3 h-4"
            style={{ background: p.color, borderRadius: 2 }}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}

export default memo(Confetti);
