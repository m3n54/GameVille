import type { Server, Socket } from 'socket.io';
import type { GameEvent, GameInstance } from './games/base';
import { getRoom, setRoomState } from './rooms';
import type { ClientToServerEvents, ServerToClientEvents, SocketData, TurnTimerMeta } from './types';

export type IOServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type StateProjector = (gameType: string, state: unknown, forPlayerId?: string) => unknown;

/**
 * Per-player state broadcast. Sea-Battle projection strips opponent ship
 * markers — every receiver gets a state projection keyed to their own id.
 */
export function broadcastPerPlayerState(
  io: IOServer,
  instance: GameInstance,
  projectState: StateProjector,
): void {
  const room = getRoom(instance.roomId);
  if (!room) return;
  for (const player of room.players) {
    if (player.isBot) continue;
    const projection = projectState(instance.gameType, instance.state, player.id);
    io.to(player.id).emit('game:state', projection);
  }
}

/**
 * Single canonical game-over broadcast + room/GAMES cleanup.
 */
export function broadcastGameOver(
  io: IOServer,
  instance: GameInstance,
  winnerId: string,
  projectState: StateProjector,
  games: Map<string, GameInstance>,
  onAfterGameOver?: (roomId: string) => void,
): void {
  if (instance.gameType === 'sea-battle') {
    broadcastPerPlayerState(io, instance, projectState);
  } else {
    io.to(instance.roomId).emit('game:state', projectState(instance.gameType, instance.state));
  }
  const room = getRoom(instance.roomId);
  let winnerName = 'Unknown';
  if (winnerId === 'team') {
    winnerName = 'Tim';
  } else if (winnerId === 'none') {
    winnerName = '-';
  } else {
    winnerName = room?.players.find((p) => p.id === winnerId)?.nickname ?? 'Unknown';
  }
  io.to(instance.roomId).emit('game:over', { winnerId, winnerName });
  setRoomState(instance.roomId, 'finished');
  games.delete(instance.roomId);
  onAfterGameOver?.(instance.roomId);
}

/**
 * Single canonical engine event dispatcher used by both live `game:action`
 * and synthetic `processTimeouts` so event routing can never drift.
 */
export function dispatchEngineEvents(
  io: IOServer,
  instance: GameInstance,
  events: GameEvent[],
  opts: {
    projectState: StateProjector;
    games: Map<string, GameInstance>;
    actingSocket?: GameSocket;
    onAfterGameOver?: (roomId: string) => void;
    getTimerMeta?: (instance: GameInstance) => TurnTimerMeta | null;
  },
): void {
  const { projectState, games, actingSocket, onAfterGameOver, getTimerMeta } = opts;
  const isSeaBattle = instance.gameType === 'sea-battle';
  const timerMeta = getTimerMeta ? getTimerMeta(instance) : null;

  for (const event of events) {
    switch (event.type) {
      case 'diceResult':
        io.to(instance.roomId).emit('game:state', projectState(instance.gameType, instance.state));
        io.to(instance.roomId).emit('game:action', { type: 'diceResult', ...event.data });
        break;
      case 'revealResult':
      case 'flagToggled':
      case 'correctGuess':
      case 'wrongGuess':
      case 'turnChange': {
        if (isSeaBattle) {
          broadcastPerPlayerState(io, instance, projectState);
        } else {
          io.to(instance.roomId).emit('game:state', projectState(instance.gameType, instance.state));
        }
        const actionType = event.type === 'turnChange' ? 'turn' : event.type;
        const withTimer = event.type === 'turnChange' || event.type === 'revealResult';
        io.to(instance.roomId).emit('game:action', {
          type: actionType,
          ...event.data,
          ...(withTimer && timerMeta ? timerMeta : {}),
        });
        break;
      }
      case 'gameOver':
        broadcastGameOver(io, instance, event.data.winnerId as string, projectState, games, onAfterGameOver);
        break;
      case 'fireResult':
        broadcastPerPlayerState(io, instance, projectState);
        io.to(instance.roomId).emit('game:action', { type: 'fireResult', ...event.data });
        break;
      case 'gameStart': {
        if (isSeaBattle) {
          broadcastPerPlayerState(io, instance, projectState);
        } else {
          io.to(instance.roomId).emit('game:state', projectState(instance.gameType, instance.state));
        }
        io.to(instance.roomId).emit('game:action', { type: 'gameStart', ...event.data });
        const firstTurn = (event.data.firstTurn ?? event.data.firstTurnId) as string | undefined;
        if (firstTurn) {
          io.to(instance.roomId).emit('game:action', {
            type: 'turn',
            nextPlayerId: firstTurn,
            ...(timerMeta ?? {}),
          });
        }
        break;
      }
      case 'shipsPlaced':
        broadcastPerPlayerState(io, instance, projectState);
        io.to(instance.roomId).emit('game:action', { type: 'shipsPlaced', ...event.data });
        break;
      case 'error':
        // Synthetic timeout errors have no actingSocket and stay silent.
        if (actingSocket) {
          actingSocket.emit('room:error', event.data as { message: string });
        }
        break;
    }
  }
}
