import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import type { IOServer } from '../broadcaster';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom, setRoomState, getRoom } from '../rooms';
import { GAMES } from '../gameService';
import type { Room, Player, GameType, SeaBattlePlayerView } from '../../../shared/types';

// === WS-E: 1-click rematch integration suite =================================
// Proves:
//   1. rejects game:rematch if caller is not in any room
//   2. rejects game:rematch from a non-host player
//   3. rejects game:rematch if room is not 'finished' (e.g. still 'playing' or 'waiting')
//   4. allows host to rematch a finished game:
//      - all players set to isReady: true
//      - broadcasts game:started, initial game:state, and turn event
//   5. handles sea-battle rematch with per-player projection

let httpServer: ReturnType<typeof createServer>;
let io: IOServer;
let port = 0;
const clients: ClientSocket[] = [];
const createdRooms: Room[] = [];

function connect(): ClientSocket {
  const c = Client(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
  clients.push(c);
  return c;
}

function waitForConnect(c: ClientSocket): Promise<void> {
  return new Promise((resolve) => c.on('connect', resolve));
}

function onceAck<T>(client: ClientSocket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => {
    client.emit(event, payload, (res: T) => resolve(res));
  });
}

function waitForGameAction(client: ClientSocket, type: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const listener = (a: unknown) => {
      const evt = a as { type?: string };
      if (evt?.type === type) {
        clearTimeout(timer);
        client.off('game:action', listener);
        resolve(evt as Record<string, unknown>);
      }
    };
    const timer = setTimeout(() => {
      client.off('game:action', listener);
      reject(new Error(`timeout waiting for game:action ${type}`));
    }, timeoutMs);
    client.on('game:action', listener);
  });
}

async function createRoom(client: ClientSocket, nickname: string): Promise<Room> {
  const ack = await onceAck<{ ok: boolean; room?: Room }>(client, 'room:create', {
    name: `Rematch Room ${nickname}`,
    nickname,
    color: '#FF9BB5',
    emoji: '🎮',
  });
  expect(ack.ok).toBe(true);
  const room = ack.room!;
  createdRooms.push(room);
  return room;
}

async function setupMatch(
  host: ClientSocket,
  joiner: ClientSocket,
  gameType: GameType = 'snakes-ladders',
): Promise<Room> {
  const room = await createRoom(host, 'rm-host');
  const joinAck = await onceAck<{ ok: boolean }>(joiner, 'room:join', {
    pin: room.pin,
    nickname: 'rm-joiner',
    color: '#A8D8EA',
    emoji: '🚀',
  });
  expect(joinAck.ok).toBe(true);

  host.emit('player:ready', { ready: true });
  joiner.emit('player:ready', { ready: true });
  host.emit('game:select', { gameType });
  await new Promise((r) => setTimeout(r, 150));

  const started = new Promise<string>((resolve) => host.once('game:started', resolve));
  host.emit('game:start');
  await started;

  return room;
}

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer, { cors: { origin: '*' } });
  registerSocketHandlers(io);

  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') {
        port = addr.port;
      }
      resolve();
    });
  });
});

afterAll(async () => {
  for (const c of clients) {
    if (c.connected) c.disconnect();
  }
  await new Promise<void>((resolve) => {
    io.close(() => {
      httpServer.close(() => resolve());
    });
  });
});

afterEach(() => {
  for (const r of createdRooms) {
    GAMES.delete(r.id);
    deleteRoom(r.id);
  }
  createdRooms.length = 0;
  for (const c of clients) {
    if (c.connected) c.disconnect();
  }
  clients.length = 0;
});

describe('WS-E: 1-click rematch', () => {
  it('rejects game:rematch if caller is not in a room', async () => {
    const c = connect();
    await waitForConnect(c);

    const errorPromise = new Promise<{ message: string }>((resolve) => {
      c.once('room:error', resolve);
    });
    c.emit('game:rematch');

    const err = await errorPromise;
    expect(err.message).toBe('Kamu belum bergabung di ruang manapun');
  });

  it('rejects game:rematch from a non-host player', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner);
    // Simulate game finished
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);

    const errorPromise = new Promise<{ message: string }>((resolve) => {
      joiner.once('room:error', resolve);
    });
    joiner.emit('game:rematch');

    const err = await errorPromise;
    expect(err.message).toBe('Hanya host yang bisa memulai rematch');
  });

  it('rejects game:rematch if room is still playing', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    await setupMatch(host, joiner);

    const errorPromise = new Promise<{ message: string }>((resolve) => {
      host.once('room:error', resolve);
    });
    host.emit('game:rematch');

    const err = await errorPromise;
    expect(err.message).toBe('Rematch hanya bisa dilakukan setelah game selesai');
  });

  it('allows host to rematch after game finishes — resets players ready, broadcasts game:started, state, and turn', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner, 'snakes-ladders');

    // Simulate game finished
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);

    // Track events on both clients
    const hostStarted = new Promise<string>((resolve) => host.once('game:started', resolve));
    const joinerStarted = new Promise<string>((resolve) => joiner.once('game:started', resolve));
    const hostState = new Promise<unknown>((resolve) => host.once('game:state', resolve));
    const joinerState = new Promise<unknown>((resolve) => joiner.once('game:state', resolve));
    const hostTurn = waitForGameAction(host, 'turn');
    const joinerTurn = waitForGameAction(joiner, 'turn');

    const playersUpdated = new Promise<Player[]>((resolve) => joiner.once('player:update', resolve));

    host.emit('game:rematch');

    const [hGame, jGame] = await Promise.all([hostStarted, joinerStarted]);
    expect(hGame).toBe('snakes-ladders');
    expect(jGame).toBe('snakes-ladders');

    const [hSt, jSt] = await Promise.all([hostState, joinerState]);
    expect((hSt as { players: unknown[] }).players).toHaveLength(2);
    expect((jSt as { players: unknown[] }).players).toHaveLength(2);

    const [hTurn, jTurn] = await Promise.all([hostTurn, joinerTurn]);
    expect(hTurn.nextPlayerId).toBeDefined();
    expect(jTurn.nextPlayerId).toBe(hTurn.nextPlayerId);

    const players = await playersUpdated;
    expect(players.every((p) => p.isReady)).toBe(true);

    // Verify room is playing again
    const activeGame = GAMES.get(room.id);
    expect(activeGame).toBeDefined();
    expect(activeGame?.gameType).toBe('snakes-ladders');
  });

  it('supports rematch for sea-battle with per-player projection', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner, 'sea-battle');

    // Simulate game finished
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);

    const hostStatePromise = new Promise<SeaBattlePlayerView>((resolve) => host.once('game:state', (s) => resolve(s as SeaBattlePlayerView)));
    const joinerStatePromise = new Promise<SeaBattlePlayerView>((resolve) => joiner.once('game:state', (s) => resolve(s as SeaBattlePlayerView)));

    host.emit('game:rematch');

    const [hostView, joinerView] = await Promise.all([hostStatePromise, joinerStatePromise]);

    // Both views must have player1Id and player2Id defined
    expect(hostView.player1Id).toBe(host.id);
    expect(hostView.player2Id).toBe(joiner.id);
    expect(joinerView.player1Id).toBe(host.id);
    expect(joinerView.player2Id).toBe(joiner.id);

    // Both grids should be fresh 10x10 setups
    expect(hostView.myGrid).toHaveLength(10);
    expect(joinerView.myGrid).toHaveLength(10);
  });

  it('rejects rematch if a player left and only 1 player remains', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner, 'snakes-ladders');

    // Simulate game finished
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);

    // Joiner leaves the room
    joiner.emit('room:leave');
    await new Promise((r) => setTimeout(r, 100));

    const errorPromise = new Promise<{ message: string }>((resolve) => {
      host.once('room:error', resolve);
    });
    host.emit('game:rematch');

    const err = await errorPromise;
    expect(err.message).toBe('Minimal 2 pemain untuk memulai game');
  });

  it('rejects rematch if composition is violated (e.g. 3 players in Sea Battle)', async () => {
    const host = connect();
    const p2 = connect();
    const p3 = connect();
    await Promise.all([waitForConnect(host), waitForConnect(p2), waitForConnect(p3)]);

    const room = await createRoom(host, 'rm-host');
    await onceAck<{ ok: boolean }>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'rm-p2',
      color: '#A8D8EA',
      emoji: '🚀',
    });
    await onceAck<{ ok: boolean }>(p3, 'room:join', {
      pin: room.pin,
      nickname: 'rm-p3',
      color: '#FFDAC1',
      emoji: '⭐',
    });

    host.emit('player:ready', { ready: true });
    p2.emit('player:ready', { ready: true });
    p3.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await new Promise((r) => setTimeout(r, 150));

    const started = new Promise<string>((resolve) => host.once('game:started', resolve));
    host.emit('game:start');
    await started;

    // Simulate game finished
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);

    // If gameType changed to sea-battle on the server room with 3 players
    getRoom(room.id)!.gameType = 'sea-battle';

    const errorPromise = new Promise<{ message: string }>((resolve) => {
      host.once('room:error', resolve);
    });
    host.emit('game:rematch');

    const err = await errorPromise;
    expect(err.message).toBe('Permainan ini hanya untuk 2 pemain');
  });

  it('room:returnToLobby resets finished room to waiting so host can switch game (P1-3)', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner, 'snakes-ladders');
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);

    const stateBack = new Promise<Room>((resolve) => host.once('room:state', resolve));
    host.emit('room:returnToLobby');
    const reset = await stateBack;
    expect(reset.state).toBe('waiting');

    const selected = new Promise<Room>((resolve) => host.once('room:state', resolve));
    host.emit('game:select', { gameType: 'hangman' });
    const afterSelect = await selected;
    expect(afterSelect.gameType).toBe('hangman');
  });

  it('evicts disconnected grace-window player on rematch (P1-4)', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner, 'snakes-ladders');
    setRoomState(room.id, 'finished');
    GAMES.delete(room.id);
    // Mark joiner as disconnected (simulating leftover grace flag)
    const liveRoom = getRoom(room.id)!;
    liveRoom.players[1]!.disconnected = true;

    const errPromise = new Promise<{ message: string }>((resolve) => host.once('room:error', resolve));
    host.emit('game:rematch');
    const err = await errPromise;
    expect(err.message).toBe('Minimal 2 pemain untuk memulai game');
    expect(getRoom(room.id)?.players).toHaveLength(1);
  });

  it('rejects client-sent pass in sea-battle and returns accurate turnPlayerId in room:sync for minesweeper (P1-10, P2-1)', async () => {
    const host = connect();
    const joiner = connect();
    await Promise.all([waitForConnect(host), waitForConnect(joiner)]);

    const room = await setupMatch(host, joiner, 'minesweeper');
    const started = waitForGameAction(host, 'gameStart');
    host.emit('game:action', { type: 'config', payload: { difficulty: 'mudah', mode: 'santai' } });
    await started;

    // Client-sent pass must be rejected in santai mode (P2-1)
    const passErr = new Promise<{ message: string }>((resolve) => host.once('room:error', resolve));
    host.emit('game:action', { type: 'pass' });
    expect((await passErr).message).toContain('lewati giliran');

    // Host reveals (0,0) → turn rotates to joiner (index 1)
    const turnToJoiner = waitForGameAction(host, 'turn');
    host.emit('game:action', { type: 'reveal', payload: { row: 0, col: 0 } });
    await turnToJoiner;

    // room:sync must report joiner.id (currentTurn=1), NOT host.id (index 0) (P1-10)
    const sync = await onceAck<{ ok: boolean; turnPlayerId?: string }>(host, 'room:sync', { pin: room.pin });
    expect(sync.ok).toBe(true);
    expect(sync.turnPlayerId).toBe(joiner.id);
  });
});
