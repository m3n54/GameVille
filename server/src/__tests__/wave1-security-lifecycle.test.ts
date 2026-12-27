import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom } from '../rooms';
import type { Room, RoomAck, SyncAck, Player } from '../../../shared/types';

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

function onceAck<T>(client: ClientSocket, event: string, payload?: unknown): Promise<T> {
  return new Promise((resolve) => {
    if (payload === undefined) {
      client.emit(event, (res: T) => resolve(res));
    } else {
      client.emit(event, payload, (res: T) => resolve(res));
    }
  });
}

async function createRoom(host: ClientSocket, nickname: string): Promise<{ room: Room; seatToken: string }> {
  const ack = await onceAck<RoomAck>(host, 'room:create', {
    name: `Wave1 ${nickname}`,
    nickname,
    color: '#FF9BB5',
    emoji: '🦊',
  });
  expect(ack.ok).toBe(true);
  expect(ack.room).toBeTruthy();
  expect(ack.seatToken).toBeTruthy();
  createdRooms.push(ack.room!);
  return { room: ack.room!, seatToken: ack.seatToken! };
}

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer, { cors: { origin: '*' } });
  registerSocketHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
});

afterEach(() => {
  for (const r of createdRooms.splice(0)) deleteRoom(r.id);
});

afterAll(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

describe('Wave 1 P0 Security & Lifecycle Regressions', () => {
  it('P0-1: rejects duplicate room:join with another player nickname and never overwrites victim seatToken', async () => {
    const host = connect();
    const attacker = connect();
    const attacker2 = connect();
    const hostReconnect = connect();
    for (const c of [host, attacker, attacker2, hostReconnect]) await waitForConnect(c);

    const { room, seatToken: hostToken } = await createRoom(host, 'BobHost');
    const joinAck = await onceAck<RoomAck>(attacker, 'room:join', {
      pin: room.pin,
      nickname: 'Alice',
      color: '#A8D8EA',
      emoji: '🐱',
    });
    expect(joinAck.ok).toBe(true);

    // Exploit attempt: attacker re-emits room:join on same PIN with BobHost's nickname
    const exploitAck = await onceAck<RoomAck>(attacker, 'room:join', {
      pin: room.pin,
      nickname: 'BobHost',
      color: '#A8D8EA',
      emoji: '🐱',
    });
    expect(exploitAck.ok).toBe(false);
    expect(exploitAck.seatToken).toBeUndefined();

    // Attacker's second socket still cannot hijack BobHost
    const hijackAck = await onceAck<SyncAck>(attacker2, 'room:sync', {
      pin: room.pin,
      nickname: 'BobHost',
      seatToken: joinAck.seatToken,
    });
    expect(hijackAck.ok).toBe(false);

    // Legitimate host's original seatToken remains intact and usable
    const validReattach = await onceAck<SyncAck>(hostReconnect, 'room:sync', {
      pin: room.pin,
      nickname: 'BobHost',
      seatToken: hostToken,
    });
    expect(validReattach.ok).toBe(true);
    expect(validReattach.room?.hostId).toBe(hostReconnect.id);
  });

  it('P0-1b: same socket repeating its own nickname on room:join remains idempotent even in a full room', async () => {
    const host = connect();
    const p2 = connect();
    for (const c of [host, p2]) await waitForConnect(c);

    const { room } = await createRoom(host, 'HostFull');
    host.emit('game:select', { gameType: 'sea-battle' }); // max 2 players
    await new Promise((r) => setTimeout(r, 50));

    const j1 = await onceAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'GuestTwo',
      color: '#A8D8EA',
      emoji: '🐢',
    });
    expect(j1.ok).toBe(true);

    const j2 = await onceAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'GuestTwo',
      color: '#A8D8EA',
      emoji: '🐢',
    });
    expect(j2.ok).toBe(true);
    expect(j2.room?.players).toHaveLength(2);
  });

  it('P0-2: explicit room:leave does not echo player:update back to the leaving socket', async () => {
    const host = connect();
    const guest = connect();
    for (const c of [host, guest]) await waitForConnect(c);

    const { room } = await createRoom(host, 'LeaveHost');
    await onceAck<RoomAck>(guest, 'room:join', {
      pin: room.pin,
      nickname: 'LeaveGuest',
      color: '#A8D8EA',
      emoji: '🐸',
    });
    await new Promise((r) => setTimeout(r, 50));

    let leaverReceivedUpdate = false;
    guest.on('player:update', () => {
      leaverReceivedUpdate = true;
    });
    const hostUpdate = new Promise<Player[]>((resolve) => host.once('player:update', resolve));

    const leaveAck = await onceAck<{ ok: boolean }>(guest, 'room:leave');
    expect(leaveAck.ok).toBe(true);
    const remaining = await hostUpdate;
    expect(remaining.map((p) => p.nickname)).toEqual(['LeaveHost']);

    await new Promise((r) => setTimeout(r, 100));
    expect(leaverReceivedUpdate).toBe(false);
  });

  it('P0-3: room:returnToLobby rejects non-host and allows host to transition all players to waiting', async () => {
    const host = connect();
    const guest = connect();
    for (const c of [host, guest]) await waitForConnect(c);

    const { room } = await createRoom(host, 'RtlHost');
    await onceAck<RoomAck>(guest, 'room:join', {
      pin: room.pin,
      nickname: 'RtlGuest',
      color: '#A8D8EA',
      emoji: '🐧',
    });
    host.emit('game:select', { gameType: 'sea-battle' });
    guest.emit('player:ready', { ready: true });
    await new Promise((r) => setTimeout(r, 80));

    const started = new Promise<string>((resolve) => guest.once('game:started', resolve));
    host.emit('game:start');
    expect(await started).toBe('sea-battle');

    // Add a 3rd player? No — sea-battle is 2p; let's finish via snakes-ladders or forfeit.
    // Finish match by testing hangman (co-op) where 6 wrong guesses ends the game with both players still in room!
    // Restart a fresh room for hangman so both host & guest remain in 'finished' state.
    host.emit('room:leave');
    guest.emit('room:leave');
    await new Promise((r) => setTimeout(r, 80));

    const { room: hRoom } = await createRoom(host, 'HangHost');
    await onceAck<RoomAck>(guest, 'room:join', {
      pin: hRoom.pin,
      nickname: 'HangGuest',
      color: '#A8D8EA',
      emoji: '🐧',
    });
    host.emit('game:select', { gameType: 'hangman' });
    guest.emit('player:ready', { ready: true });
    await new Promise((r) => setTimeout(r, 80));

    const hStarted = new Promise<string>((resolve) => guest.once('game:started', resolve));
    host.emit('game:start');
    expect(await hStarted).toBe('hangman');

    // Host configures hangman to start playing
    const gameStartEvt = new Promise<void>((resolve) => {
      const fn = (a: unknown) => {
        if ((a as { type?: string })?.type === 'gameStart') {
          host.off('game:action', fn);
          resolve();
        }
      };
      host.on('game:action', fn);
    });
    host.emit('game:action', { type: 'config', payload: { language: 'en' } });
    await gameStartEvt;

    // Exhaust attempts alternating host & guest until game:over
    const overPromise = new Promise<{ winnerId: string }>((resolve) => host.once('game:over', resolve));
    const letters = 'qzjxvwkbfghmpcdylrnstaei';
    let turnSocket: ClientSocket = host;
    const onTurn = (a: unknown) => {
      const evt = a as { type?: string; nextPlayerId?: string };
      if (evt?.type === 'turn') {
        turnSocket = evt.nextPlayerId === host.id ? host : guest;
      }
    };
    host.on('game:action', onTurn);
    for (const ch of letters) {
      let finished = false;
      const race = await Promise.race([
        overPromise.then(() => { finished = true; }),
        new Promise<void>((r) => setTimeout(r, 25)),
      ]);
      void race;
      if (finished) break;
      turnSocket.emit('game:action', { type: 'guess', payload: { letter: ch } });
      await new Promise((r) => setTimeout(r, 25));
    }
    host.off('game:action', onTurn);
    await overPromise;

    // Non-host attempts room:returnToLobby → rejected with room:error
    const guestErr = new Promise<{ message: string }>((resolve) => guest.once('room:error', resolve));
    guest.emit('room:returnToLobby');
    const err = await guestErr;
    expect(err.message).toMatch(/host/i);

    const stillFinished = await onceAck<SyncAck>(host, 'room:sync', { pin: hRoom.pin });
    expect(stillFinished.room?.state).toBe('finished');

    // Host invokes room:returnToLobby → guest receives room:state with state='waiting'
    const guestRoomState = new Promise<Room>((resolve) => guest.once('room:state', resolve));
    host.emit('room:returnToLobby');
    const updated = await guestRoomState;
    expect(updated.state).toBe('waiting');
  }, 15_000);
});
