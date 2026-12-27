import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom, getRoom } from '../rooms';
import { clearRoomSpectators, getSpectatorCount, getSpectatedRoom } from '../spectators';
import { GAMES, sweepRooms } from '../gameService';
import { setBotDelayProvider, resetBotDelayProvider } from '../bots/botRunner';
import type {
  RoomAck,
  SyncAck,
  SpectateAck,
  PublicRoomSummary,
  SeaBattlePlayerView,
  Player,
  SnakesLaddersState,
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
  resetBotDelayProvider();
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
    expect(privReject.error).toBe('Ruang tidak ditemukan atau tidak dapat ditonton');

    // Waiting public room rejected
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    const waitReject = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(waitReject.ok).toBe(false);
    expect(waitReject.error).toBe('Permainan belum dimulai');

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

  it('rejects new spectators on finished rooms while keeping existing spectators until returnToLobby', async () => {
    const host = connect();
    const p2 = connect();
    const spec = connect();
    const lateSpec = connect();
    await Promise.all([waitForConnect(host), waitForConnect(p2), waitForConnect(spec), waitForConnect(lateSpec)]);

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

    // Mark room finished (simulating completed match)
    getRoom(room.id)!.state = 'finished';

    // New spectator cannot join an already-finished room
    const finishedReject = await emitAck<SpectateAck>(lateSpec, 'room:spectate', { pin: room.pin });
    expect(finishedReject.ok).toBe(false);
    expect(finishedReject.error).toBe('Permainan sudah selesai');
    expect(getSpectatorCount(room.id)).toBe(1);

    // Existing spectator remains connected until host returns room to lobby
    let endedReason = '';
    spec.on('spectate:ended', (d) => { endedReason = d.reason; });
    host.emit('room:returnToLobby');
    await waitForCondition(() => endedReason === 'Permainan kembali ke lobby');
    expect(getSpectatorCount(room.id)).toBe(0);
  });

  it('clears prior spectating when room:sync restores a grace-window seat', async () => {
    // Room 1: game in progress where p2 disconnects into grace window
    const h1 = connect();
    const p2 = connect();
    // Room 2: another public playing room that the reconnecting socket spectates first
    const h2 = connect();
    const p2b = connect();
    await Promise.all([h1, p2, h2, p2b].map(waitForConnect));

    const r1 = (await emitAck<RoomAck>(h1, 'room:create', { name: 'GraceRoom', nickname: 'H1', color: '#FF6B6B', emoji: '🦊' })).room!;
    const p2Join = await emitAck<RoomAck>(p2, 'room:join', { pin: r1.pin, nickname: 'Returning', color: '#4ECDC4', emoji: '🐱' });
    const seatToken = p2Join.seatToken!;
    const r2 = (await emitAck<RoomAck>(h2, 'room:create', { name: 'OtherSpec', nickname: 'H2', color: '#FF6B6B', emoji: '🦊' })).room!;
    await emitAck<RoomAck>(p2b, 'room:join', { pin: r2.pin, nickname: 'P2B', color: '#4ECDC4', emoji: '🐱' });
    createdRoomIds.push(r1.id, r2.id);

    p2.emit('player:ready', { ready: true });
    p2b.emit('player:ready', { ready: true });
    h1.emit('game:select', { gameType: 'snakes-ladders' });
    h2.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(r1.id)?.gameType === 'snakes-ladders' && getRoom(r2.id)?.gameType === 'snakes-ladders');

    await emitAck(h2, 'room:setVisibility', { isPublic: true });
    h1.emit('game:start');
    h2.emit('game:start');
    await waitForCondition(() => GAMES.has(r1.id) && GAMES.has(r2.id));

    // p2 disconnects mid-game -> enters 60s grace window
    p2.disconnect();
    await waitForCondition(() => getRoom(r1.id)?.players.some((p) => p.nickname === 'Returning' && p.disconnected) === true);

    // A fresh socket first spectates r2, then reclaims its grace seat in r1 via room:sync
    const rejoined = connect();
    await waitForConnect(rejoined);
    let r2SpecCount = -1;
    h2.on('spectator:count', (c: number) => { r2SpecCount = c; });

    const specAck = await emitAck<SpectateAck>(rejoined, 'room:spectate', { pin: r2.pin });
    expect(specAck.ok).toBe(true);
    await waitForCondition(() => r2SpecCount === 1);

    const syncAck = await emitAck<SyncAck>(rejoined, 'room:sync', {
      pin: r1.pin,
      nickname: 'Returning',
      seatToken,
    });
    expect(syncAck.ok).toBe(true);

    // Must no longer be registered as a spectator of r2
    expect(getSpectatedRoom(rejoined.id!)).toBeUndefined();
    expect(getSpectatorCount(r2.id)).toBe(0);
    await waitForCondition(() => r2SpecCount === 0);
  });

  it('pushes lobby:rooms updates to watchers on bot-triggered gameOver and background sweepRooms', async () => {
    setBotDelayProvider(() => 10);
    const watcher = connect();
    const host = connect();
    await Promise.all([waitForConnect(watcher), waitForConnect(host)]);

    let lastRooms: PublicRoomSummary[] = [];
    watcher.on('lobby:rooms', (rooms) => { lastRooms = rooms; });
    watcher.emit('lobby:watch');

    const room = (await emitAck<RoomAck>(host, 'room:create', { name: 'BotWatch', nickname: 'Host', color: '#FF6B6B', emoji: '🦊' })).room!;
    createdRoomIds.push(room.id);
    await emitAck(host, 'bot:add');
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id));
    await waitForCondition(() => lastRooms.some((r) => r.pin === room.pin && r.state === 'playing'));

    // Set up ladders 2..7 -> 100 so after host rolls from 10, the bot's roll from 1 wins immediately
    const inst = GAMES.get(room.id)!;
    const state = inst.state as SnakesLaddersState;
    state.snakes = [];
    state.players[0]!.position = 10;
    state.players[1]!.position = 1;
    state.ladders = [
      [2, 100],
      [3, 100],
      [4, 100],
      [5, 100],
      [6, 100],
      [7, 100],
    ];
    host.emit('game:action', { type: 'roll' });

    // Watcher should receive updated lobby:rooms showing room state === 'finished' via bot gameOver
    await waitForCondition(() => lastRooms.some((r) => r.pin === room.pin && r.state === 'finished'));

    // Background sweepRooms removes the stale finished room and notifies watchers
    sweepRooms(Date.now() + 3 * 60 * 60 * 1000, io);
    await waitForCondition(() => !lastRooms.some((r) => r.pin === room.pin));
  });
});
