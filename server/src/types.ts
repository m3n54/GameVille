export type {
  GameType, Player, Room, PublicRoomSummary, SpectateAck,
  ServerToClientEvents, ClientToServerEvents,
  RoomAck, SyncAck, TurnTimerMeta, GameAction,
  SnakesLaddersState, HangmanState, HangmanView, Ship, SeaBattleState, SeaBattlePlayerView,
  MinesweeperState, MinesweeperView, Cell,
  MinesweeperDifficulty, MinesweeperMode, CellState,
} from '../../shared/types';

export interface SocketData {
  nickname?: string;
  exited?: boolean;
}
