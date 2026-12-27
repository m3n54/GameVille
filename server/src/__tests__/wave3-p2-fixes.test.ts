import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import {
  deleteRoom,
  findByPlayer,
  getRoom,
  issueSeatToken,
  verifySeatToken,
} from '../rooms';
import { clearRoomSpectators } from '../spectators';
import { GAMES } from '../gameService';
import type { JuraganKotaState } from '../games/juragan-kota';
import type {
  JuraganCard,
  RoomAck,
  SpectateAck,
  SyncAck,
} from '../../../shared/types';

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
  httpServer = createServer();
  io = new Server(httpServer, { cors: { origin: '*' } });
  registerSocketHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
});

afterEach(() => {
  for (const c of clients.splice(0)) c.disconnect();
  for (const id of createdRoomIds.splice(0)) {
    GAMES.delete(id);
    clearRoomSpectators(id);
    deleteRoom(id);
  }
});

afterAll(async () => {
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

describe('P2-1: room:sync multi-room ghosting fix', () => {
  it('exits previous waiting room (membership + Socket.IO channel) when switching PIN via room:sync reattach', async () => {
    const hostA = connect();
    const hostB = connect();
    const originalGuestB = connect();
    const switcher = connect();
    await Promise.all([hostA, hostB, originalGuestB, switcher].map(waitForConnect));

    // Room A (waiting): hostA + switcher
    const ackA = await emitAck<RoomAck>(hostA, 'room:create', {
      name: 'Room A',
      nickname: 'HostA',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const roomA = ackA.room!;
    createdRoomIds.push(roomA.id);
    await emitAck<RoomAck>(switcher, 'room:join', {
      pin: roomA.pin,
      nickname: 'SwitcherA',
      color: '#4ECDC4',
      emoji: '🐱',
    });

    // Room B (waiting): hostB + originalGuestB (who owns a valid seatToken)
    const ackB = await emitAck<RoomAck>(hostB, 'room:create', {
      name: 'Room B',
      nickname: 'HostB',
      color: '#FF6B6B',
      emoji: '🐻',
    });
    const roomB = ackB.room!;
    createdRoomIds.push(roomB.id);
    const joinB = await emitAck<RoomAck>(originalGuestB, 'room:join', {
      pin: roomB.pin,
      nickname: 'SeatB',
      color: '#FFE66D',
      emoji: '🐼',
    });
    const tokenB = joinB.seatToken!;

    // Invalid seatToken must NOT eject switcher from Room A
    const badSync = await emitAck<SyncAck>(switcher, 'room:sync', {
      pin: roomB.pin,
      nickname: 'SeatB',
      seatToken: '0'.repeat(64),
    });
    expect(badSync.ok).toBe(false);
    expect(findByPlayer(switcher.id!)?.id).toBe(roomA.id);
    expect(getRoom(roomA.id)?.players.some((p) => p.id === switcher.id)).toBe(true);

    // Valid seatToken switches switcher cleanly from Room A -> Room B
    const okSync = await emitAck<SyncAck>(switcher, 'room:sync', {
      pin: roomB.pin,
      nickname: 'SeatB',
      seatToken: tokenB,
    });
    expect(okSync.ok).toBe(true);
    expect(okSync.room?.id).toBe(roomB.id);

    // Must be completely removed from Room A players & Socket.IO channel
    expect(getRoom(roomA.id)?.players.some((p) => p.id === switcher.id)).toBe(false);
    const serverSock = io.sockets.sockets.get(switcher.id!);
    expect(serverSock?.rooms.has(roomA.id)).toBe(false);
    expect(serverSock?.rooms.has(roomB.id)).toBe(true);
    expect(findByPlayer(switcher.id!)?.id).toBe(roomB.id);
  });

  it('exits previous waiting room when switching PIN via room:sync mid-game grace restore', async () => {
    const hostA = connect();
    const hostB = connect();
    const guestB = connect();
    const switcher = connect();
    await Promise.all([hostA, hostB, guestB, switcher].map(waitForConnect));

    // Room A (waiting): hostA + switcher
    const roomA = (
      await emitAck<RoomAck>(hostA, 'room:create', {
        name: 'Wait A',
        nickname: 'HostA',
        color: '#FF6B6B',
        emoji: '🦊',
      })
    ).room!;
    createdRoomIds.push(roomA.id);
    await emitAck<RoomAck>(switcher, 'room:join', {
      pin: roomA.pin,
      nickname: 'SwitcherA',
      color: '#4ECDC4',
      emoji: '🐱',
    });

    // Room B (playing): hostB + guestB, then guestB disconnects into grace window
    const roomB = (
      await emitAck<RoomAck>(hostB, 'room:create', {
        name: 'Play B',
        nickname: 'HostB',
        color: '#FF6B6B',
        emoji: '🐻',
      })
    ).room!;
    createdRoomIds.push(roomB.id);
    const joinB = await emitAck<RoomAck>(guestB, 'room:join', {
      pin: roomB.pin,
      nickname: 'GraceSeat',
      color: '#FFE66D',
      emoji: '🐼',
    });
    const tokenB = joinB.seatToken!;
    guestB.emit('player:ready', { ready: true });
    hostB.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(roomB.id)?.gameType === 'snakes-ladders');
    hostB.emit('game:start');
    await waitForCondition(() => GAMES.has(roomB.id));

    guestB.disconnect();
    await waitForCondition(
      () => getRoom(roomB.id)?.players.some((p) => p.nickname === 'GraceSeat' && p.disconnected) === true,
    );

    // Switcher reclaims GraceSeat in Room B -> must exit Room A completely
    const syncAck = await emitAck<SyncAck>(switcher, 'room:sync', {
      pin: roomB.pin,
      nickname: 'GraceSeat',
      seatToken: tokenB,
    });
    expect(syncAck.ok).toBe(true);
    expect(syncAck.room?.id).toBe(roomB.id);
    expect(getRoom(roomA.id)?.players.some((p) => p.id === switcher.id)).toBe(false);
    const serverSock = io.sockets.sockets.get(switcher.id!);
    expect(serverSock?.rooms.has(roomA.id)).toBe(false);
    expect(serverSock?.rooms.has(roomB.id)).toBe(true);
    expect(findByPlayer(switcher.id!)?.id).toBe(roomB.id);
  });

  it('refuses room:sync to a different PIN while currently in an active playing room', async () => {
    const hostA = connect();
    const p2A = connect();
    const hostB = connect();
    const guestB = connect();
    await Promise.all([hostA, p2A, hostB, guestB].map(waitForConnect));

    // Room A (playing)
    const roomA = (
      await emitAck<RoomAck>(hostA, 'room:create', {
        name: 'Active A',
        nickname: 'HostA',
        color: '#FF6B6B',
        emoji: '🦊',
      })
    ).room!;
    createdRoomIds.push(roomA.id);
    await emitAck<RoomAck>(p2A, 'room:join', {
      pin: roomA.pin,
      nickname: 'P2A',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    p2A.emit('player:ready', { ready: true });
    hostA.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(roomA.id)?.gameType === 'snakes-ladders');
    hostA.emit('game:start');
    await waitForCondition(() => GAMES.has(roomA.id));

    // Room B (waiting) with a valid token
    const roomB = (
      await emitAck<RoomAck>(hostB, 'room:create', {
        name: 'Target B',
        nickname: 'HostB',
        color: '#FF6B6B',
        emoji: '🐻',
      })
    ).room!;
    createdRoomIds.push(roomB.id);
    const joinB = await emitAck<RoomAck>(guestB, 'room:join', {
      pin: roomB.pin,
      nickname: 'TargetSeat',
      color: '#FFE66D',
      emoji: '🐼',
    });

    // p2A tries to sync into Room B while Room A is playing -> rejected
    const rejectAck = await emitAck<SyncAck>(p2A, 'room:sync', {
      pin: roomB.pin,
      nickname: 'TargetSeat',
      seatToken: joinB.seatToken!,
    });
    expect(rejectAck.ok).toBe(false);
    expect(rejectAck.error).toBe('Keluar dari permainan aktif terlebih dahulu');
    expect(findByPlayer(p2A.id!)?.id).toBe(roomA.id);
    expect(getRoom(roomA.id)?.players.some((p) => p.id === p2A.id)).toBe(true);
  });
});

describe('P2-2: verifySeatToken UTF-8 byte-length safety', () => {
  it('returns false without throwing RangeError for 64-char multi-byte UTF-8 tokens', () => {
    const roomId = 'test-room-utf8';
    const token = issueSeatToken(roomId, 'Alice');
    expect(token).toHaveLength(64);
    expect(verifySeatToken(roomId, 'Alice', token)).toBe(true);

    // 64 UTF-16 code units, 128 UTF-8 bytes
    const multiByteToken = 'é'.repeat(64);
    expect(multiByteToken.length).toBe(64);
    expect(Buffer.byteLength(multiByteToken, 'utf8')).toBe(128);
    expect(() => verifySeatToken(roomId, 'Alice', multiByteToken)).not.toThrow();
    expect(verifySeatToken(roomId, 'Alice', multiByteToken)).toBe(false);

    // 32 4-byte emoji = 64 UTF-16 code units, 128 UTF-8 bytes
    const emojiToken = '🦊'.repeat(32);
    expect(emojiToken.length).toBe(64);
    expect(Buffer.byteLength(emojiToken, 'utf8')).toBe(128);
    expect(() => verifySeatToken(roomId, 'Alice', emojiToken)).not.toThrow();
    expect(verifySeatToken(roomId, 'Alice', emojiToken)).toBe(false);

    // Same-byte-length wrong ASCII token still returns false
    const wrongAscii = (token[0] === 'a' ? 'b' : 'a') + token.slice(1);
    expect(verifySeatToken(roomId, 'Alice', wrongAscii)).toBe(false);

    deleteRoom(roomId);
  });
});

describe('P2-3: room:spectate private PIN oracle prevention', () => {
  it('returns identical error for nonexistent PIN and private room PIN', async () => {
    const host = connect();
    const p2 = connect();
    const spec = connect();
    await Promise.all([host, p2, spec].map(waitForConnect));

    const room = (
      await emitAck<RoomAck>(host, 'room:create', {
        name: 'Private Match',
        nickname: 'Host',
        color: '#FF6B6B',
        emoji: '🦊',
      })
    ).room!;
    createdRoomIds.push(room.id);
    await emitAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'P2',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    p2.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');

    const missingAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: '000000' });
    const privateWaitingAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });

    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id));
    const privatePlayingAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });

    expect(missingAck.ok).toBe(false);
    expect(privateWaitingAck.ok).toBe(false);
    expect(privatePlayingAck.ok).toBe(false);
    expect(missingAck.error).toBe('Ruang tidak ditemukan atau tidak dapat ditonton');
    expect(privateWaitingAck.error).toBe(missingAck.error);
    expect(privatePlayingAck.error).toBe(missingAck.error);
  });
});

describe('P2-4: jk:moveWildcard does not reset AFK lastActionAt timer', () => {
  it('preserves instance.lastActionAt on accepted jk:moveWildcard while normal actions still reset it', async () => {
    const host = connect();
    const p2 = connect();
    await Promise.all([host, p2].map(waitForConnect));

    const room = (
      await emitAck<RoomAck>(host, 'room:create', {
        name: 'JK Timer',
        nickname: 'Host',
        color: '#FF6B6B',
        emoji: '🦊',
      })
    ).room!;
    createdRoomIds.push(room.id);
    await emitAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'P2',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    p2.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'juragan-kota' });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'juragan-kota');
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id));

    const instance = GAMES.get(room.id)!;
    const state = instance.state as JuraganKotaState;
    const activePlayer = state.players[state.currentTurn]!;
    const activeSocket = activePlayer.id === host.id ? host : p2;

    const wildCard: JuraganCard = {
      id: 'w-test-1',
      type: 'wildcard',
      name: 'Wildcard Test',
      value: 2,
      colors: ['kopi', 'pasar'],
    };
    activePlayer.properties = [{ color: 'kopi', cards: [wildCard] }];

    // Backdate lastActionAt to simulate an aging turn
    const backdatedAt = Date.now() - 50_000;
    instance.lastActionAt = backdatedAt;

    // Move wildcard from kopi -> pasar (free 0-budget action)
    activeSocket.emit('game:action', {
      type: 'jk:moveWildcard',
      payload: { cardId: 'w-test-1', toColor: 'pasar' },
    });

    await waitForCondition(() => {
      const s = GAMES.get(room.id)?.state as JuraganKotaState | undefined;
      const p = s?.players.find((pl) => pl.id === activePlayer.id);
      return p?.properties.some((set) => set.color === 'pasar' && set.cards.some((c) => c.id === 'w-test-1')) === true;
    });

    // Free wildcard move must NOT extend lastActionAt
    expect(instance.lastActionAt).toBe(backdatedAt);

    // Normal turn-ending action MUST update lastActionAt
    activeSocket.emit('game:action', { type: 'jk:endTurn' });
    await waitForCondition(() => instance.lastActionAt > backdatedAt);
    expect(instance.lastActionAt).toBeGreaterThan(backdatedAt);
  });
});

describe('P2-5: room:join pre-validation preserves prevRoom membership on failure', () => {
  it('keeps player in prevRoom when joining a nonexistent PIN or colliding nickname, and exits cleanly on valid join', async () => {
    const hostA = connect();
    const hostB = connect();
    const mover = connect();
    await Promise.all([hostA, hostB, mover].map(waitForConnect));

    const roomA = (
      await emitAck<RoomAck>(hostA, 'room:create', {
        name: 'Prev Room',
        nickname: 'HostA',
        color: '#FF6B6B',
        emoji: '🦊',
      })
    ).room!;
    const roomB = (
      await emitAck<RoomAck>(hostB, 'room:create', {
        name: 'Next Room',
        nickname: 'TakenNick',
        color: '#FF6B6B',
        emoji: '🐻',
      })
    ).room!;
    createdRoomIds.push(roomA.id, roomB.id);

    await emitAck<RoomAck>(mover, 'room:join', {
      pin: roomA.pin,
      nickname: 'Mover',
      color: '#4ECDC4',
      emoji: '🐱',
    });

    // 1) Typo'd PIN -> rejected, mover stays in roomA
    const badPinAck = await emitAck<RoomAck>(mover, 'room:join', {
      pin: '999999',
      nickname: 'Mover',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    expect(badPinAck.ok).toBe(false);
    expect(findByPlayer(mover.id!)?.id).toBe(roomA.id);
    expect(getRoom(roomA.id)?.players.some((p) => p.id === mover.id)).toBe(true);
    expect(io.sockets.sockets.get(mover.id!)?.rooms.has(roomA.id)).toBe(true);

    // 2) Taken nickname in target room -> rejected, mover stays in roomA
    const dupNickAck = await emitAck<RoomAck>(mover, 'room:join', {
      pin: roomB.pin,
      nickname: 'TakenNick',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    expect(dupNickAck.ok).toBe(false);
    expect(dupNickAck.error).toBe('Nickname sudah dipakai di ruang ini!');
    expect(findByPlayer(mover.id!)?.id).toBe(roomA.id);
    expect(getRoom(roomA.id)?.players.some((p) => p.id === mover.id)).toBe(true);

    // 3) Valid room:join -> leaves roomA and joins roomB
    const validJoinAck = await emitAck<RoomAck>(mover, 'room:join', {
      pin: roomB.pin,
      nickname: 'FreshNick',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    expect(validJoinAck.ok).toBe(true);
    expect(validJoinAck.room?.id).toBe(roomB.id);
    expect(getRoom(roomA.id)?.players.some((p) => p.id === mover.id)).toBe(false);
    expect(io.sockets.sockets.get(mover.id!)?.rooms.has(roomA.id)).toBe(false);
    expect(findByPlayer(mover.id!)?.id).toBe(roomB.id);
  });
});
