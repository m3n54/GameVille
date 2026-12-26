import type { GameType, Player, Room } from '@/types';

export function getMaxPlayersForGame(gameType: GameType | null): number {
  return gameType === 'sea-battle' ? 2 : 4;
}

export function canAddBot(
  players: readonly Player[],
  gameType: GameType | null,
  isHost: boolean,
  roomState: Room['state'],
): boolean {
  if (!isHost || roomState !== 'waiting') return false;
  return players.length < getMaxPlayersForGame(gameType);
}
