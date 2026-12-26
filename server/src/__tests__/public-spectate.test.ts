import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom, getRoom } from '../rooms';
import { clearRoomSpectators, getSpectatorCount } from '../spectators';
import { GAMES } from '../gameService';
import type {
  RoomAck,
  SpectateAck,
  PublicRoomSummary,
  SeaBattlePlayerView,
  Player,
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
  io = new Server(httpServer);
  registerSocketHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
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

describe('Public Rooms & Spectator Mode integration', () => {
  it('pushes public room list to lobby watchers on host visibility toggle and rejects non-host toggle', async () => {
    const watcher = connect();
    const host = connect();
    const guest = connect();
    await Promise.all([waitForConnect(watcher), waitForConnect(host), waitForConnect(guest)]);

    let lastRooms: PublicRoomSummary[] = [];
    let pushCount = 0;
    watcher.on('lobby:rooms', (rooms) => {
      lastRooms = rooms;
      pushCount++;
    });
    watcher.emit('lobby:watch');
    await waitForCondition(() => pushCount >= 1);

    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Publik Seru',
      nickname: 'Host',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const room = created.room!;
    createdRoomIds.push(room.id);

    await emitAck<RoomAck>(guest, 'room:join', {
      pin: room.pin,
      nickname: 'Guest',
      color: '#4ECDC4',
      emoji: '🐱',
    });

    const denied = await emitAck<{ ok: boolean; error?: string }>(guest, 'room:setVisibility', { isPublic: true });
    expect(denied.ok).toBe(false);

    const allowed = await emitAck<{ ok: boolean; error?: string }>(host, 'room:setVisibility', { isPublic: true });
    expect(allowed.ok).toBe(true);

    await waitForCondition(() => lastRooms.some((r) => r.pin === room.pin));
    const entry = lastRooms.find((r) => r.pin === room.pin)!;
    expect(entry.joinable).toBe(true);
    expect(entry.playerCount).toBe(2);

    // Unwatch stops further updates
    const countBeforeUnwatch = pushCount;
    watcher.emit('lobby:unwatch');
    await new Promise((r) => setTimeout(r, 50));
    await emitAck(host, 'room:setVisibility', { isPublic: false });
    await new Promise((r) => setTimeout(r, 80));
    expect(pushCount).toBe(countBeforeUnwatch);
  });

  it('enforces spectator rules, strips Sea Battle ships on join and live fire, blocks actions/chat, allows emoji reactions, and ends on private toggle', async () => {
    const host = connect();
    const p2 = connect();
    const spec = connect();
    await Promise.all([waitForConnect(host), waitForConnect(p2), waitForConnect(spec)]);

    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Arena SB',
      nickname: 'Host',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    const room = created.room!;
    createdRoomIds.push(room.id);

    await emitAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'P2',
      color: '#4ECDC4',
      emoji: '🐱',
    });
    p2.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'sea-battle' });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'sea-battle');

    // Private room rejected
    const privReject = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(privReject.ok).toBe(false);

    // Waiting public room rejected
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    const waitReject = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(waitReject.ok).toBe(false);

    // Start game & place ships for both players
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id));
    host.emit('game:action', { type: 'autoPlace' });
    p2.emit('game:action', { type: 'autoPlace' });
    await waitForCondition(() => (GAMES.get(room.id)?.state as { phase?: string })?.phase === 'playing');

    // Active player cannot spectate
    const selfReject = await emitAck<SpectateAck>(host, 'room:spectate', { pin: room.pin });
    expect(selfReject.ok).toBe(false);

    // Track spectator:count updates on host HUD
    let hostSpecCount = -1;
    host.on('spectator:count', (c: number) => { hostSpecCount = c; });

    // Now spectate succeeds with zero leaked 'S' markers
    const specAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(specAck.ok).toBe(true);
    expect(specAck.spectatorCount).toBe(1);
    const view = specAck.gameState as SeaBattlePlayerView;
    expect(view.myGrid.flat().includes('S')).toBe(false);
    expect(view.enemyGrid.flat().includes('S')).toBe(false);
    expect(view.myShips).toEqual([]);
    await waitForCondition(() => hostSpecCount === 1);

    // Live game:action state update to spectator also strips 'S'
    let liveSpecState: SeaBattlePlayerView | null = null;
    spec.on('game:state', (s: SeaBattlePlayerView) => { liveSpecState = s; });
    const currentTurn = (GAMES.get(room.id)?.state as { currentTurn?: string })?.currentTurn;
    const shooter = currentTurn === host.id ? host : p2;
    shooter.emit('game:action', { type: 'fire', payload: { row: 0, col: 0 } });
    await waitForCondition(() => liveSpecState !== null);
    expect(liveSpecState!.myGrid.flat().includes('S')).toBe(false);
    expect(liveSpecState!.enemyGrid.flat().includes('S')).toBe(false);
    expect(liveSpecState!.myShips).toEqual([]);

    // Spectator cannot chat or play actions, and never receives player chat
    let hostGotChat = false;
    let specGotChat = false;
    host.on('chat:received', () => { hostGotChat = true; });
    spec.on('chat:received', () => { specGotChat = true; });
    spec.emit('chat:message', { text: 'halo' });
    spec.emit('game:action', { type: 'fire', payload: { row: 1, col: 1 } });
    host.emit('chat:message', { text: 'rahasia tim' });

    // Spectator CAN send emoji reactions
    let hostReaction: { nickname: string; emoji: string } | null = null;
    host.on('reaction:received', (r) => { hostReaction = r; });
    spec.emit('reaction:send', { emoji: '🔥' });
    await waitForCondition(() => hostReaction !== null);
    expect(hostReaction).toMatchObject({ nickname: '👁️ Penonton', emoji: '🔥' });
    expect(hostGotChat).toBe(false);
    expect(specGotChat).toBe(false);

    // Host flips back to private -> spectator gets spectate:ended and host count resets to 0
    let endedReason = '';
    spec.on('spectate:ended', (d) => { endedReason = d.reason; });
    await emitAck(host, 'room:setVisibility', { isPublic: false });
    await waitForCondition(() => endedReason.length > 0 && hostSpecCount === 0);
    expect(getSpectatorCount(room.id)).toBe(0);
  });

  it('updates old room spectator channel and count when spectator switches rooms, and handles leaveSpectate / returnToLobby / mid-game player:update', async () => {
    const h1 = connect();
    const p1 = connect();
    const h2 = connect();
    const p2 = connect();
    const spec = connect();
    await Promise.all([h1, p1, h2, p2, spec].map(waitForConnect));

    const r1 = (await emitAck<RoomAck>(h1, 'room:create', { name: 'R1', nickname: 'H1', color: '#FF6B6B', emoji: '🦊' })).room!;
    const r2 = (await emitAck<RoomAck>(h2, 'room:create', { name: 'R2', nickname: 'H2', color: '#FF6B6B', emoji: '🦊' })).room!;
    createdRoomIds.push(r1.id, r2.id);

    await emitAck<RoomAck>(p1, 'room:join', { pin: r1.pin, nickname: 'P1', color: '#4ECDC4', emoji: '🐱' });
    await emitAck<RoomAck>(p2, 'room:join', { pin: r2.pin, nickname: 'P2', color: '#4ECDC4', emoji: '🐱' });
    p1.emit('player:ready', { ready: true });
    p2.emit('player:ready', { ready: true });
    h1.emit('game:select', { gameType: 'snakes-ladders' });
    h2.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(r1.id)?.gameType === 'snakes-ladders' && getRoom(r2.id)?.gameType === 'snakes-ladders');

    await emitAck(h1, 'room:setVisibility', { isPublic: true });
    await emitAck(h2, 'room:setVisibility', { isPublic: true });
    h1.emit('game:start');
    h2.emit('game:start');
    await waitForCondition(() => GAMES.has(r1.id) && GAMES.has(r2.id));

    let r1SpecCount = -1;
    let r2SpecCount = -1;
    h1.on('spectator:count', (c: number) => { r1SpecCount = c; });
    h2.on('spectator:count', (c: number) => { r2SpecCount = c; });

    // Spectate room 1
    const ack1 = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: r1.pin });
    expect(ack1.ok).toBe(true);
    await waitForCondition(() => r1SpecCount === 1);

    // Switch to room 2 -> room 1 count drops to 0 and room 2 count becomes 1
    const ack2 = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: r2.pin });
    expect(ack2.ok).toBe(true);
    await waitForCondition(() => r1SpecCount === 0 && r2SpecCount === 1);
    expect(getSpectatorCount(r1.id)).toBe(0);
    expect(getSpectatorCount(r2.id)).toBe(1);

    // Mid-game disconnect updates player list for spectators in room 2
    let specPlayers: Player[] | null = null;
    spec.on('player:update', (players: Player[]) => { specPlayers = players; });
    p2.disconnect();
    await waitForCondition(() => specPlayers !== null && specPlayers.some((p) => p.disconnected));

    // Explicit leaveSpectate resets room 2 count to 0
    const leaveAck = await emitAck<{ ok: boolean }>(spec, 'room:leaveSpectate');
    expect(leaveAck.ok).toBe(true);
    await waitForCondition(() => r2SpecCount === 0);
    expect(getSpectatorCount(r2.id)).toBe(0);
  });

  it('ends spectators when host returns finished room to lobby', async () => {
    const host = connect();
    const p2 = connect();
    const spec = connect();
    await Promise.all([waitForConnect(host), waitForConnect(p2), waitForConnect(spec)]);

    const room = (await emitAck<RoomAck>(host, 'room:create', { name: 'LobbyRet', nickname: 'Host', color: '#FF6B6B', emoji: '🦊' })).room!;
    createdRoomIds.push(room.id);
    await emitAck<RoomAck>(p2, 'room:join', { pin: room.pin, nickname: 'P2', color: '#4ECDC4', emoji: '🐱' });
    p2.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id));

    const specAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(specAck.ok).toBe(true);

    // Mark room finished (simulating completed match) and return to lobby
    getRoom(room.id)!.state = 'finished';
    let endedReason = '';
    spec.on('spectate:ended', (d) => { endedReason = d.reason; });
    host.emit('room:returnToLobby');
    await waitForCondition(() => endedReason === 'Permainan kembali ke lobby');
    expect(getSpectatorCount(room.id)).toBe(0);
  });
});
