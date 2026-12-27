import type { GameType, PublicRoomSummary, Room } from '@/types';

export function formatGameName(gameType: GameType | null): string {
  switch (gameType) {
    case 'snakes-ladders':
      return '🐍 Ular Tangga';
    case 'hangman':
      return '💀 Hangman';
    case 'sea-battle':
      return '⚓ Sea Battle';
    case 'minesweeper':
      return '💣 Minesweeper';
    case 'juragan-kota':
      return '🏙️ Juragan Kota';
    default:
      return '🎮 Belum Dipilih';
  }
}

export function formatRoomStatus(state: Room['state']): string {
  switch (state) {
    case 'waiting':
      return 'Menunggu';
    case 'playing':
      return 'Sedang Main';
    case 'finished':
      return 'Selesai';
  }
}

export function getPublicRoomAction(
  room: Pick<PublicRoomSummary, 'joinable' | 'spectatable'>,
): 'join' | 'spectate' | 'none' {
  if (room.joinable) return 'join';
  if (room.spectatable) return 'spectate';
  return 'none';
}
