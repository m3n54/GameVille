'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import CreateRoom from '@/components/lobby/CreateRoom';
import JoinRoom from '@/components/lobby/JoinRoom';
import PublicRoomList from '@/components/lobby/PublicRoomList';
import Card from '@/components/ui/Card';
import { useSocket } from '@/hooks/useSocket';
import { useRoom } from '@/hooks/useRoom';

export default function HomePage() {
  const router = useRouter();
  const { socket, connected } = useSocket();
  const { createRoom, joinRoom, error, submitting } = useRoom(socket);
  const [selectedPin, setSelectedPin] = useState<{ pin: string; seq: number }>({ pin: '', seq: 0 });
  const [activeForm, setActiveForm] = useState<'create' | 'join' | null>(null);
  const joinSectionRef = useRef<HTMLDivElement | null>(null);

  const handleCreateRoom = (name: string, nickname: string, color: string, emoji: string) => {
    setActiveForm('create');
    createRoom(name, nickname, color, emoji);
  };

  const handleJoinRoom = (pin: string, nickname: string, color: string, emoji: string) => {
    setActiveForm('join');
    joinRoom(pin, nickname, color, emoji);
  };

  const handleSelectJoinPin = (pin: string) => {
    setSelectedPin((prev) => ({ pin, seq: prev.seq + 1 }));
    joinSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <main className="min-h-screen flex flex-col items-center justify-center p-4 py-10">
      <motion.div
        initial={{ y: -20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 200, damping: 15 }}
        className="text-center mb-10"
      >
        <h1 className="text-5xl md:text-7xl font-bold text-primary mb-2">
          🎮 GameVille
        </h1>
        <p className="text-lg text-cute-muted">Main bareng teman, seru bareng!</p>
      </motion.div>

      <div className="flex flex-col md:flex-row gap-6 w-full max-w-2xl">
        <Card title="🆕 Buat Ruang Baru">
          <CreateRoom
            onCreate={handleCreateRoom}
            error={activeForm === 'create' ? error : null}
            submitting={activeForm === 'create' && submitting}
          />
        </Card>

        <div ref={joinSectionRef} className="flex-1 flex">
          <Card title="🔗 Masuk Ruang">
            <JoinRoom
              onJoin={handleJoinRoom}
              error={activeForm === 'join' ? error : null}
              submitting={activeForm === 'join' && submitting}
              initialPin={selectedPin.pin}
              pinSelectionSeq={selectedPin.seq}
            />
          </Card>
        </div>
      </div>

      <div className="w-full max-w-2xl mt-6">
        <Card title="🌐 Ruang Publik">
          <PublicRoomList
            socket={socket}
            connected={connected}
            onSelectJoinPin={handleSelectJoinPin}
            onSpectate={(pin) => router.push(`/room/${pin}?spectate=1`)}
          />
        </Card>
      </div>
    </main>
  );
}
