'use client';

import type { Player } from '@/types';
import PlayerCard from './PlayerCard';

interface PlayerListProps {
  players: Player[];
  myId: string | undefined;
  maxPlayers?: number;
  canManageBots?: boolean;
  canAddBot?: boolean;
  onAddBot?: () => void;
  onRemoveBot?: (botId: string) => void;
}

export default function PlayerList({
  players,
  myId,
  maxPlayers = 4,
  canManageBots = false,
  canAddBot = false,
  onAddBot,
  onRemoveBot,
}: PlayerListProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold text-cute-text text-lg">
          Pemain ({players.length}/{maxPlayers})
        </h3>
        {canManageBots && onAddBot && (
          <button
            type="button"
            onClick={onAddBot}
            disabled={!canAddBot}
            className="px-3 py-1.5 rounded-button text-xs font-bold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            🤖 + Tambah Bot
          </button>
        )}
      </div>
      {players.map((p) => (
        <PlayerCard
          key={p.id}
          player={p}
          isMe={p.id === myId}
          canRemove={Boolean(canManageBots && p.isBot)}
          onRemove={onRemoveBot ? () => onRemoveBot(p.id) : undefined}
        />
      ))}
    </div>
  );
}
