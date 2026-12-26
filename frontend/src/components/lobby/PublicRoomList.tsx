'use client';

import { useEffect, useState } from 'react';
import { Socket } from 'socket.io-client';
import Button from '@/components/ui/Button';
import { formatGameName, formatRoomStatus, getPublicRoomAction } from '@/lib/publicRoomUtils';
import type { PublicRoomSummary, ServerToClientEvents, ClientToServerEvents } from '@/types';

interface PublicRoomListProps {
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  connected: boolean;
  onSelectJoinPin: (pin: string) => void;
  onSpectate: (pin: string) => void;
}

const STATUS_BADGE_CLASSES: Record<PublicRoomSummary['state'], string> = {
  waiting: 'bg-green-50 text-green-700 border-green-200',
  playing: 'bg-pink-50 text-pink-700 border-pink-200',
  finished: 'bg-gray-100 text-cute-muted border-gray-200',
};

export default function PublicRoomList({
  socket,
  connected,
  onSelectJoinPin,
  onSpectate,
}: PublicRoomListProps) {
  const [rooms, setRooms] = useState<PublicRoomSummary[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!socket || !connected) return;

    const onLobbyRooms = (list: PublicRoomSummary[]) => {
      setRooms(list);
      setLoaded(true);
    };

    socket.on('lobby:rooms', onLobbyRooms);
    socket.emit('lobby:watch');

    return () => {
      socket.off('lobby:rooms', onLobbyRooms);
      socket.emit('lobby:unwatch');
    };
  }, [socket, connected]);

  if (!connected || !loaded) {
    return (
      <p className="text-sm text-cute-muted text-center py-4">
        ⏳ Memuat daftar ruang publik...
      </p>
    );
  }

  if (rooms.length === 0) {
    return (
      <div className="text-center py-6 space-y-1">
        <p className="text-sm font-semibold text-cute-text">
          Belum ada ruang publik saat ini
        </p>
        <p className="text-xs text-cute-muted">
          Buat ruang baru lalu ubah visibilitas ke 🌐 Ruang Publik agar teman lain bisa langsung bergabung atau menonton!
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {rooms.map((r) => {
        const action = getPublicRoomAction(r);
        return (
          <div
            key={r.pin}
            className="border-2 border-gray-100 rounded-cute p-4 flex flex-col justify-between gap-3 bg-white hover:border-pink-200 transition-colors"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-cute-text truncate">{r.name}</p>
                  <p className="text-xs text-cute-muted truncate">
                    Host: {r.hostNickname} · PIN {r.pin}
                  </p>
                </div>
                <span
                  className={`shrink-0 inline-flex items-center px-2.5 py-0.5 rounded-full border text-xs font-bold ${STATUS_BADGE_CLASSES[r.state]}`}
                >
                  {formatRoomStatus(r.state)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-pink-50 text-cute-text font-semibold">
                  {formatGameName(r.gameType)}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-gray-100 text-cute-text font-semibold">
                  👥 {r.playerCount}/{r.maxPlayers}
                </span>
                {r.botCount > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 font-semibold">
                    🤖 {r.botCount} bot
                  </span>
                )}
                {r.spectatorCount > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-semibold">
                    👁️ {r.spectatorCount}
                  </span>
                )}
              </div>
            </div>

            <div>
              {action === 'join' && (
                <Button
                  size="sm"
                  onClick={() => onSelectJoinPin(r.pin)}
                  className="w-full"
                >
                  🔗 Gabung
                </Button>
              )}
              {action === 'spectate' && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onSpectate(r.pin)}
                  className="w-full"
                >
                  👁️ Tonton
                </Button>
              )}
              {action === 'none' && (
                <Button size="sm" variant="ghost" disabled className="w-full">
                  Penuh
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
