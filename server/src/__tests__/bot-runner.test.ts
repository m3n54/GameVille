import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import { broadcastPerPlayerState, type IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom, getRoom } from '../rooms';
import { GAMES, stateForClient, computeNextTurnId, getTurnTimerMeta, evictDisconnectedPlayers } from '../gameService';
import { setBotDelayProvider, resetBotDelayProvider, cancelAllBotTurns, fallbackActionFor, scheduleBotTurnIfNeeded } from '../bots/botRunner';
import type { GameInstance } from '../games/base';
import type { RoomAck, SyncAck, SeaBattlePlayerView, SnakesLaddersState, MinesweeperView, HangmanView } from '../../../shared/types';

let httpServer: ReturnType<typeof createServer>;
let io: IOServer;
let port = 0;
const clients: ClientSocket[] = [];
const createdRoomIds: string[] = [];

function connect(): ClientSocket {
  const c = Client(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
  clients.push(c);
  return c;
}

function waitForConnect(c: ClientSocket): Promise<void> {
  return new Promise((resolve) => c.on('connect', resolve));
}

function emitAck<T>(c: ClientSocket, event: string, ...args: unknown[]): Promise<T> {
  return new Promise((resolve) => {
    c.emit(event, ...args, (res: T) => resolve(res));
  });
}

function waitForCondition(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Condition timed out'));
      }
    }, 15);
  });
}

beforeAll(async () => {
  setBotDelayProvider(() => 0);
  httpServer = createServer();
  io = new Server(httpServer);
  registerSocketHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
});

afterEach(() => {
  cancelAllBotTurns();
  for (const c of clients.splice(0)) c.disconnect();
  for (const id of createdRoomIds.splice(0)) {
    GAMES.delete(id);
    deleteRoom(id);
  }
});

afterAll(async () => {
  resetBotDelayProvider();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

describe('BotRunner & Socket bot integration', () => {
  it('supports bot:add and bot:remove via socket with host-only enforcement', async () => {
    const host = connect();
    const guest = connect();
    await Promise.all([waitForConnect(host), waitForConnect(guest)]);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Solo Test',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    expect(created.ok).toBe(true);
    const room = created.room!;
    createdRoomIds.push(room.id);

    const joined = await emitAck<RoomAck>(guest, 'room:join', {
      pin: room.pin,
      nickname: 'Guest',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    expect(joined.ok).toBe(true);

    // Non-host cannot add a bot
    const guestAdd = await emitAck<{ ok: boolean; error?: string }>(guest, 'bot:add');
    expect(guestAdd.ok).toBe(false);

    const addRes = await emitAck<{ ok: boolean; error?: string }>(host, 'bot:add');
    expect(addRes.ok).toBe(true);
    const liveRoom = getRoom(room.id)!;
    expect(liveRoom.players).toHaveLength(3);
    const bot = liveRoom.players.find((p) => p.isBot)!;
    expect(bot).toBeDefined();

    // Non-host cannot remove a bot
    const guestRm = await emitAck<{ ok: boolean; error?: string }>(guest, 'bot:remove', { botId: bot.id });
    expect(guestRm.ok).toBe(false);

    const rmRes = await emitAck<{ ok: boolean; error?: string }>(host, 'bot:remove', { botId: bot.id });
    expect(rmRes.ok).toBe(true);
    expect(getRoom(room.id)!.players).toHaveLength(2);
  });

  it('auto-plays bot turn after human rolls in Snakes & Ladders', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'SL Solo',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'snakes-ladders');

    host.emit('game:start');
    await waitForCondition(() => GAMES.has(roomId));

    // Human (index 0) rolls -> bot (index 1) should roll automatically and return turn to index 0 (or finish)
    host.emit('game:action', { type: 'roll' });
    await waitForCondition(() => {
      const inst = GAMES.get(roomId);
      if (!inst) return true; // game over
      const s = inst.state as SnakesLaddersState;
      return s.players[1]!.position > 0 && s.currentTurn === 0;
    });

    const inst = GAMES.get(roomId);
    if (inst) {
      const s = inst.state as SnakesLaddersState;
      expect(s.players[1]!.position).toBeGreaterThan(0);
    }
  });

  it('auto-places bot fleet in Sea Battle setup and fires back after human shot', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'SB Solo',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'sea-battle' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'sea-battle');

    let lastView: SeaBattlePlayerView | null = null;
    host.on('game:state', (s) => { lastView = s as SeaBattlePlayerView; });

    host.emit('game:start');
    // Bot should autoPlace in parallel during setup
    await waitForCondition(() => (lastView?.enemyShipsPlaced ?? 0) === 5);

    host.emit('game:action', { type: 'autoPlace' });
    await waitForCondition(() => lastView?.phase === 'playing');

    // Human fires -> bot fires back -> turn returns to human (or game ends)
    host.emit('game:action', { type: 'fire', payload: { row: 0, col: 0 } });
    await waitForCondition(() => {
      if (!lastView) return false;
      const shotsOnMe = lastView.myGrid.flat().filter((c) => c === 'H' || c === 'M').length;
      return shotsOnMe >= 1;
    });
    expect(lastView!.myGrid.flat().filter((c) => c === 'H' || c === 'M').length).toBeGreaterThanOrEqual(1);
  });

  it('plays bot turns in Hangman after host sends config', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Hangman Solo',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'hangman' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'hangman');

    let hView: HangmanView | null = null;
    host.on('game:state', (s) => { hView = s as HangmanView; });

    host.emit('game:start');
    await waitForCondition(() => hView?.phase === 'config');
    host.emit('game:action', { type: 'config', payload: { language: 'id' } });
    await waitForCondition(() => hView?.phase === 'playing');

    // Human guesses Q -> bot guesses automatically -> guessedLetters reaches >= 2
    host.emit('game:action', { type: 'guess', payload: { letter: 'Q' } });
    await waitForCondition(() => (hView?.guessedLetters.length ?? 0) >= 2);
    expect(hView!.guessedLetters.length).toBeGreaterThanOrEqual(2);
  });

  it('plays bot turn in Minesweeper after host configures and reveals first cell', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Mines Solo',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'minesweeper' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'minesweeper');

    let mView: MinesweeperView | null = null;
    host.on('game:state', (s) => { mView = s as MinesweeperView; });

    host.emit('game:start');
    await waitForCondition(() => mView?.phase === 'config');
    host.emit('game:action', { type: 'config', payload: { difficulty: 'mudah', mode: 'santai' } });
    await waitForCondition(() => mView?.phase === 'playing');

    // Human reveals (0,0) -> turn passes to bot -> bot acts -> turn returns to human (index 0) or game finishes
    host.emit('game:action', { type: 'reveal', payload: { row: 0, col: 0 } });
    await waitForCondition(() => {
      if (!mView) return false;
      if (mView.winner !== null) return true;
      const revealedOrFlagged = mView.cells.flat().filter((c) => c.state !== 'hidden').length;
      return mView.currentTurn === 0 && revealedOrFlagged >= 2;
    });
    expect(mView).not.toBeNull();
  });

  it('cleans up room, game instance, and bot timers when last human explicitly leaves mid-game', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Leave Solo',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'snakes-ladders');
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(roomId));

    await emitAck<{ ok: boolean }>(host, 'room:leave');
    expect(getRoom(roomId)).toBeUndefined();
    expect(GAMES.has(roomId)).toBe(false);
  });

  it('pauses bot turn while sole human is disconnected and resumes after mid-game reconnect', async () => {
    setBotDelayProvider(() => 200);
    try {
      const host = connect();
      await waitForConnect(host);
      const created = await emitAck<RoomAck>(host, 'room:create', {
        name: 'Pause Resume',
        nickname: 'Menza',
        color: '#FF6B6B',
        emoji: '🦊',
      });
      const room = created.room!;
      const seatToken = created.seatToken!;
      createdRoomIds.push(room.id);

      await emitAck(host, 'bot:add');
      host.emit('game:select', { gameType: 'snakes-ladders' });
      await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');
      host.emit('game:start');
      await waitForCondition(() => GAMES.has(room.id));

      // Human rolls -> bot turn scheduled with 200ms delay -> human disconnects immediately into grace window
      host.emit('game:action', { type: 'roll' });
      await waitForCondition(() => {
        const s = GAMES.get(room.id)?.state as SnakesLaddersState | undefined;
        return s?.currentTurn === 1;
      });
      host.disconnect();
      await waitForCondition(() => getRoom(room.id)?.players.some((p) => !p.isBot && p.disconnected) === true);

      // Wait past bot delay: bot must NOT move while zero connected humans remain
      await new Promise((r) => setTimeout(r, 280));
      const pausedState = GAMES.get(room.id)!.state as SnakesLaddersState;
      expect(pausedState.players[1]!.position).toBe(0);
      expect(pausedState.currentTurn).toBe(1);

      // Human reconnects via room:sync -> restoreMidGameSeat resumes bot turn
      setBotDelayProvider(() => 0);
      const reconnected = connect();
      await waitForConnect(reconnected);
      const syncAck = await emitAck<SyncAck>(reconnected, 'room:sync', {
        pin: room.pin,
        nickname: 'Menza',
        seatToken,
      });
      expect(syncAck.ok).toBe(true);

      await waitForCondition(() => {
        const inst = GAMES.get(room.id);
        if (!inst) return true;
        const s = inst.state as SnakesLaddersState;
        return s.players[1]!.position > 0 && s.currentTurn === 0;
      });
      const resumed = GAMES.get(room.id)?.state as SnakesLaddersState | undefined;
      if (resumed) {
        expect(resumed.players[1]!.position).toBeGreaterThan(0);
      }
    } finally {
      setBotDelayProvider(() => 0);
    }
  });

  it('skips bots in broadcastPerPlayerState so no game:state is emitted to bot socket IDs', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Broadcast Opt',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'sea-battle' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'sea-battle');
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(roomId));

    const emittedTargets: string[] = [];
    const mockIo = {
      to: vi.fn((target: string) => {
        emittedTargets.push(target);
        return { emit: vi.fn() };
      }),
    } as unknown as IOServer;

    const inst = GAMES.get(roomId)!;
    const bot = getRoom(roomId)!.players.find((p) => p.isBot)!;
    broadcastPerPlayerState(mockIo, inst, stateForClient);

    expect(emittedTargets).toContain(host.id);
    expect(emittedTargets).not.toContain(bot.id);
  });

  it('selects appropriate fallback actions per game type and phase', () => {
    const mk = (gameType: GameInstance['gameType'], state: unknown): GameInstance => ({
      roomId: 'r1',
      gameType,
      state,
      playerOrder: ['h1', 'b1'],
      lastActionAt: Date.now(),
    });

    expect(fallbackActionFor(mk('sea-battle', { phase: 'setup' }))).toEqual({ type: 'autoPlace' });
    expect(fallbackActionFor(mk('sea-battle', { phase: 'playing' }))).toEqual({ type: 'pass' });
    expect(fallbackActionFor(mk('sea-battle', { phase: 'finished' }))).toBeNull();
    expect(fallbackActionFor(mk('snakes-ladders', { phase: 'rolling' }))).toEqual({ type: 'roll' });
    expect(fallbackActionFor(mk('minesweeper', { phase: 'playing' }))).toEqual({ type: 'pass' });
    expect(fallbackActionFor(mk('minesweeper', { phase: 'config' }))).toBeNull();
    expect(fallbackActionFor(mk('hangman', { phase: 'playing' }))).toBeNull();
  });

  it('does not overwrite instance.state on error-only action results and recovers via fallback', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Fallback Guard',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomId = created.room!.id;
    createdRoomIds.push(roomId);

    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(roomId)?.gameType === 'snakes-ladders');
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(roomId));

    const inst = GAMES.get(roomId)!;
    const originalState = inst.state as SnakesLaddersState;
    originalState.currentTurn = 1; // bot's turn

    const poisonedState = { ...originalState, currentTurn: 99 };
    const seenStates: unknown[] = [];
    const seenActions: string[] = [];
    let callCount = 0;

    const fakeEngine = {
      gameType: 'snakes-ladders' as const,
      createInitialState: () => originalState,
      removePlayer: () => ({ playerOrder: inst.playerOrder, gameOver: false }),
      handleAction: (state: unknown, _playerId: string, action: { type: string }) => {
        seenStates.push(state);
        seenActions.push(action.type);
        callCount += 1;
        if (callCount === 1) {
          // Primary action returns error-only with a poisoned newState
          return { newState: poisonedState, events: [{ type: 'error' as const, data: { message: 'bad' } }] };
        }
        // Fallback roll succeeds and advances turn back to human
        const recovered = { ...(state as SnakesLaddersState), currentTurn: 0 };
        return { newState: recovered, events: [{ type: 'turnChange' as const, data: { nextPlayerId: host.id } }] };
      },
    };

    scheduleBotTurnIfNeeded(io, roomId, {
      games: GAMES,
      engines: { 'snakes-ladders': fakeEngine },
      stateForClient,
      computeNextTurnId,
      getTurnTimerMeta,
      evictDisconnectedPlayers,
    });

    await waitForCondition(() => callCount >= 2);
    expect(seenActions).toEqual(['roll', 'roll']);
    // Second call (fallback) must receive originalState, NEVER poisonedState
    expect(seenStates[1]).toBe(originalState);
    expect((inst.state as SnakesLaddersState).currentTurn).toBe(0);
  });
});
