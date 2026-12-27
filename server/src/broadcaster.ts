import type { Server, Socket } from 'socket.io';
import type { GameEvent, GameInstance } from './games/base';
import { getRoom, setRoomState } from './rooms';
import { spectatorChannel } from './spectators';
import type { ClientToServerEvents, ServerToClientEvents, SocketData, TurnTimerMeta } from './types';

export type IOServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type StateProjector = (gameType: string, state: unknown, forPlayerId?: string) => unknown;
export type SpectatorProjector = (gameType: string, state: unknown) => unknown;

/**
 * Per-player state broadcast. Per-player games (e.g. Sea Battle) strip opponent
 * hidden state — every human receiver gets a state projection keyed to their own id.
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
 * Generalized state broadcast for both players and spectators.
 */
export function broadcastGameState(
  io: IOServer,
  instance: GameInstance,
  projectState: StateProjector,
  opts: { isPerPlayer: boolean; projectSpectatorState?: SpectatorProjector },
): void {
  if (opts.isPerPlayer) {
    broadcastPerPlayerState(io, instance, projectState);
  } else {
    io.to(instance.roomId).emit('game:state', projectState(instance.gameType, instance.state));
  }
  if (opts.projectSpectatorState) {
    io.to(spectatorChannel(instance.roomId)).emit(
      'game:state',
      opts.projectSpectatorState(instance.gameType, instance.state),
    );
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
  opts?: { isPerPlayer?: boolean; projectSpectatorState?: SpectatorProjector },
): void {
  const isPerPlayer = opts?.isPerPlayer ?? (instance.gameType === 'sea-battle' || instance.gameType === 'juragan-kota');
  broadcastGameState(io, instance, projectState, {
    isPerPlayer,
    projectSpectatorState: opts?.projectSpectatorState,
  });
  const room = getRoom(instance.roomId);
  let winnerName = 'Unknown';
  if (winnerId === 'team') {
    winnerName = 'Tim';
  } else if (winnerId === 'none') {
    winnerName = '-';
  } else {
    winnerName = room?.players.find((p) => p.id === winnerId)?.nickname ?? 'Unknown';
  }
  setRoomState(instance.roomId, 'finished');
  if (room) {
    io.to(instance.roomId).to(spectatorChannel(instance.roomId)).emit('room:state', room);
  }
  io.to(instance.roomId).to(spectatorChannel(instance.roomId)).emit('game:over', { winnerId, winnerName });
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
    projectSpectatorState?: SpectatorProjector;
    isPerPlayer?: boolean;
    games: Map<string, GameInstance>;
    actingSocket?: GameSocket;
    onAfterGameOver?: (roomId: string) => void;
    getTimerMeta?: (instance: GameInstance) => TurnTimerMeta | null;
  },
): void {
  const { projectState, projectSpectatorState, games, actingSocket, onAfterGameOver, getTimerMeta } = opts;
  const isPerPlayer = opts.isPerPlayer ?? (instance.gameType === 'sea-battle' || instance.gameType === 'juragan-kota');
  const timerMeta = getTimerMeta ? getTimerMeta(instance) : null;
  const audience = () => io.to(instance.roomId).to(spectatorChannel(instance.roomId));
  const emitState = () =>
    broadcastGameState(io, instance, projectState, {
      isPerPlayer,
      projectSpectatorState,
    });

  for (const event of events) {
    switch (event.type) {
      case 'diceResult':
        emitState();
        audience().emit('game:action', { type: 'diceResult', ...event.data });
        break;
      case 'revealResult':
      case 'flagToggled':
      case 'correctGuess':
      case 'wrongGuess':
      case 'turnChange': {
        emitState();
        const actionType = event.type === 'turnChange' ? 'turn' : event.type;
        const withTimer = event.type === 'turnChange' || event.type === 'revealResult';
        audience().emit('game:action', {
          type: actionType,
          ...event.data,
          ...(withTimer && timerMeta ? timerMeta : {}),
        });
        break;
      }
      case 'gameOver':
        broadcastGameOver(io, instance, event.data.winnerId as string, projectState, games, onAfterGameOver, {
          isPerPlayer,
          projectSpectatorState,
        });
        break;
      case 'fireResult':
        emitState();
        audience().emit('game:action', { type: 'fireResult', ...event.data });
        break;
      case 'gameStart': {
        emitState();
        audience().emit('game:action', { type: 'gameStart', ...event.data });
        const firstTurn = (event.data.firstTurn ?? event.data.firstTurnId) as string | undefined;
        if (firstTurn) {
          audience().emit('game:action', {
            type: 'turn',
            nextPlayerId: firstTurn,
            ...(timerMeta ?? {}),
          });
        }
        break;
      }
      case 'shipsPlaced':
        emitState();
        audience().emit('game:action', { type: 'shipsPlaced', ...event.data });
        break;
      case 'jkUpdate':
        emitState();
        audience().emit('game:action', {
          type: 'jkUpdate',
          ...event.data,
          ...(timerMeta ?? {}),
        });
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
