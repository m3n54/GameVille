import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { NextFunction, Request, Response } from 'express';
import type { IOServer, GameSocket } from '../broadcaster';
import { registerSocketHandlers, clientIpKey, safeHandler } from '../socketHandlers';
import {
  createRoom as createRoomDomain,
  joinRoom,
  leaveRoom,
  deleteRoom,
  getRoom,
  listRooms,
  setRoomState,
  toggleReady,
  markPendingExit,
  takePendingExitByNickname,
  MAX_ROOMS,
  EMPTY_ROOM_TTL_MS,
  getEmptyRoomSince,
} from '../rooms';
import {
  GAMES,
  TURN_TIMEOUT_MS,
  sweepRooms,
  allowEvent,
  sweepRateBuckets,
  clearRateLimitsForSocket,
  startRateBucketSweeper,
  stopRateBucketSweeper,
  stopAllSweepers,
  getRateBucketCount,
  MAX_RATE_BUCKETS,
} from '../gameService';
import { clearRoomSpectators, getSpectatorCount } from '../spectators';
import { consolidateIncompleteSets, removeAssetCard } from '../games/juragan-kota/rules';
import { JuraganKotaEngine, type JuraganKotaState } from '../games/juragan-kota';
import { MinesweeperEngine } from '../games/minesweeper';
import { SeaBattleEngine } from '../games/sea-battle';
import { parseServerPort, createPublicRoomsHandler } from '../index';
import type {
  Room,
  RoomAck,
  SyncAck,
  SpectateAck,
  PublicRoomSummary,
  SnakesLaddersState,
  JuraganCard,
  SeaBattleState,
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

function waitForGameAction(
  client: ClientSocket,
  type: string,
  timeoutMs = 4_000,
): Promise<Record<string, unknown>> {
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
  for (const room of listRooms()) {
    GAMES.delete(room.id);
    clearRoomSpectators(room.id);
    deleteRoom(room.id);
  }
  sweepRateBuckets(Date.now() + 10 * 60_000);
});

afterAll(async () => {
  stopAllSweepers();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

describe('P1-1: restoreMidGameSeat & finishImmediateMidGameExit', () => {
  it('broadcasts updated game:state with renamed player ID to players & spectators and resets active turn timer on rejoin', async () => {
    const host = connect();
    const joiner = connect();
    const spec = connect();
    await Promise.all([host, joiner, spec].map(waitForConnect));

    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'P1-1 Rejoin',
      nickname: 'HostA',
      color: '#FF9BB5',
      emoji: '🦊',
    });
    const room = created.room!;
    const hostToken = created.seatToken!;
    createdRoomIds.push(room.id);

    await emitAck<RoomAck>(joiner, 'room:join', {
      pin: room.pin,
      nickname: 'GuestB',
      color: '#A8D8EA',
      emoji: '🐢',
    });
    joiner.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');

    const firstTurn = waitForGameAction(host, 'turn');
    host.emit('game:start');
    await firstTurn;

    const specAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(specAck.ok).toBe(true);

    // Age lastActionAt to simulate 80s elapsed on host's active turn
    const inst = GAMES.get(room.id)!;
    const oldHostId = host.id!;
    inst.lastActionAt = Date.now() - 80_000;

    // Host disconnects mid-game (enters grace window)
    host.disconnect();
    await waitForCondition(
      () => getRoom(room.id)?.players.some((p) => p.nickname === 'HostA' && p.disconnected) === true,
    );

    // Listen for live state & turn broadcasts on surviving player and spectator
    let joinerLatestState: SnakesLaddersState | null = null;
    let specLatestState: SnakesLaddersState | null = null;
    joiner.on('game:state', (s: SnakesLaddersState) => {
      joinerLatestState = s;
    });
    spec.on('game:state', (s: SnakesLaddersState) => {
      specLatestState = s;
    });
    const joinerTurn = waitForGameAction(joiner, 'turn');

    const restoredHost = connect();
    await waitForConnect(restoredHost);
    let restoredGotState = false;
    restoredHost.on('game:state', () => {
      restoredGotState = true;
    });

    const syncAck = await emitAck<SyncAck>(restoredHost, 'room:sync', {
      pin: room.pin,
      nickname: 'HostA',
      seatToken: hostToken,
    });
    expect(syncAck.ok).toBe(true);
    expect(syncAck.turnPlayerId).toBe(restoredHost.id);
    // Active rejoining player must get a refreshed timer (not ~10s remaining)
    expect(syncAck.turnRemainingMs).toBeGreaterThan(TURN_TIMEOUT_MS - 5_000);

    await waitForCondition(() => joinerLatestState !== null && specLatestState !== null);
    expect(joinerLatestState!.players.some((p) => p.id === restoredHost.id)).toBe(true);
    expect(joinerLatestState!.players.some((p) => p.id === oldHostId)).toBe(false);
    expect(specLatestState!.players.some((p) => p.id === restoredHost.id)).toBe(true);
    expect(specLatestState!.players.some((p) => p.id === oldHostId)).toBe(false);
    // Socket joined room BEFORE broadcast
    await waitForCondition(() => restoredGotState);

    const turnEvt = await joinerTurn;
    expect(turnEvt.nextPlayerId).toBe(restoredHost.id);
    expect(turnEvt.turnRemainingMs as number).toBeGreaterThan(TURN_TIMEOUT_MS - 5_000);
  });

  it('resets turn timer when active player leaves in 3p match, preserves timer when non-active leaves, and notifies public watchers on forfeit gameOver', async () => {
    const watcher = connect();
    const p1 = connect();
    const p2 = connect();
    const p3 = connect();
    await Promise.all([watcher, p1, p2, p3].map(waitForConnect));

    let publicRooms: PublicRoomSummary[] = [];
    watcher.on('lobby:rooms', (rooms) => {
      publicRooms = rooms;
    });
    watcher.emit('lobby:watch');

    const created = await emitAck<RoomAck>(p1, 'room:create', {
      name: 'P1-1 Exit',
      nickname: 'P1',
      color: '#FF9BB5',
      emoji: '🦊',
    });
    const room = created.room!;
    createdRoomIds.push(room.id);
    await emitAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'P2',
      color: '#A8D8EA',
      emoji: '🐢',
    });
    await emitAck<RoomAck>(p3, 'room:join', {
      pin: room.pin,
      nickname: 'P3',
      color: '#FFE66D',
      emoji: '🐱',
    });
    p2.emit('player:ready', { ready: true });
    p3.emit('player:ready', { ready: true });
    p1.emit('game:select', { gameType: 'snakes-ladders' });
    await emitAck(p1, 'room:setVisibility', { isPublic: true });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');

    const openTurn = waitForGameAction(p1, 'turn');
    p1.emit('game:start');
    await openTurn;
    await waitForCondition(() => publicRooms.some((r) => r.pin === room.pin && r.state === 'playing'));

    // Age lastActionAt by 50s while P1 is active. P3 (non-active) leaves -> timer must NOT reset.
    const inst = GAMES.get(room.id)!;
    const agedTimestamp = Date.now() - 50_000;
    inst.lastActionAt = agedTimestamp;

    const turnAfterP3 = waitForGameAction(p1, 'turn');
    await emitAck(p3, 'room:leave');
    const evtAfterP3 = await turnAfterP3;
    expect(evtAfterP3.nextPlayerId).toBe(p1.id);
    expect(inst.lastActionAt).toBe(agedTimestamp);

    // Now P1 (active) leaves -> 2p becomes 1p forfeit gameOver -> watchers get 'finished' update!
    const gameOverP2 = new Promise<{ winnerId: string }>((resolve) => p2.once('game:over', resolve));
    await emitAck(p1, 'room:leave');
    const over = await gameOverP2;
    expect(over.winnerId).toBe(p2.id);
    await waitForCondition(() => publicRooms.some((r) => r.pin === room.pin && r.state === 'finished'));

    // Also verify active-turn leave in 3p resets lastActionAt for next active player
    const a1 = connect();
    const a2 = connect();
    const a3 = connect();
    await Promise.all([a1, a2, a3].map(waitForConnect));
    const created2 = await emitAck<RoomAck>(a1, 'room:create', {
      name: 'P1-1 ActiveLeave',
      nickname: 'A1',
      color: '#FF9BB5',
      emoji: '🦊',
    });
    const room2 = created2.room!;
    createdRoomIds.push(room2.id);
    await emitAck<RoomAck>(a2, 'room:join', {
      pin: room2.pin,
      nickname: 'A2',
      color: '#A8D8EA',
      emoji: '🐢',
    });
    await emitAck<RoomAck>(a3, 'room:join', {
      pin: room2.pin,
      nickname: 'A3',
      color: '#FFE66D',
      emoji: '🐱',
    });
    a2.emit('player:ready', { ready: true });
    a3.emit('player:ready', { ready: true });
    a1.emit('game:select', { gameType: 'snakes-ladders' });
    await waitForCondition(() => getRoom(room2.id)?.gameType === 'snakes-ladders');
    const openTurn2A1 = waitForGameAction(a1, 'turn');
    const openTurn2A2 = waitForGameAction(a2, 'turn');
    a1.emit('game:start');
    await Promise.all([openTurn2A1, openTurn2A2]);

    const inst2 = GAMES.get(room2.id)!;
    inst2.lastActionAt = Date.now() - 75_000;
    const turnForA2 = waitForGameAction(a2, 'turn');
    await emitAck(a1, 'room:leave');
    const evtForA2 = await turnForA2;
    expect(evtForA2.nextPlayerId).toBe(a2.id);
    expect(evtForA2.turnRemainingMs as number).toBeGreaterThan(TURN_TIMEOUT_MS - 5_000);
  });
});

describe('P1-2: JuraganKotaEngine set consolidation', () => {
  const makeProp = (id: string, color: 'kopi' | 'pasar' | 'bisnis'): JuraganCard => ({
    id,
    type: 'property',
    name: id,
    value: 2,
    colors: [color],
  });

  const makeWild = (id: string, colors: ('kopi' | 'pasar' | 'bisnis')[]): JuraganCard => ({
    id,
    type: 'wildcard',
    name: id,
    value: 2,
    colors,
  });

  it('consolidateIncompleteSets merges multiple incomplete sets up to DISTRICT_SET_SIZE and drops emptied sets', () => {
    const player = {
      properties: [
        { color: 'pasar' as const, cards: [makeProp('s1', 'pasar')] },
        { color: 'pasar' as const, cards: [makeProp('s2', 'pasar'), makeProp('s3', 'pasar')] },
        { color: 'pasar' as const, cards: [makeProp('s4', 'pasar')] },
      ],
    };

    consolidateIncompleteSets(player, 'pasar');

    const pasarSets = player.properties.filter((s) => s.color === 'pasar');
    expect(pasarSets).toHaveLength(2);
    expect(pasarSets.map((s) => s.cards.length).sort((a, b) => b - a)).toEqual([3, 1]);
  });

  it('removeAssetCard consolidates fragmented sets after removing a card from a previously complete set', () => {
    const player = {
      bank: [] as JuraganCard[],
      properties: [
        { color: 'kopi' as const, cards: [makeProp('k1', 'kopi'), makeProp('k2', 'kopi')] },
        { color: 'kopi' as const, cards: [makeProp('k3', 'kopi')] },
      ],
    };

    const removed = removeAssetCard(player, 'k1');
    expect(removed?.source).toBe('property');
    expect(removed?.color).toBe('kopi');

    // Remaining k2 + k3 must consolidate into a single complete kopi set (2/2)
    expect(player.properties).toHaveLength(1);
    expect(player.properties[0]?.cards.map((c) => c.id)).toEqual(['k2', 'k3']);
  });

  it('handleMoveWildcard consolidates remaining incomplete sets of old color before checkWin', () => {
    const engine = new JuraganKotaEngine();
    const state = engine.createInitialState(['p1', 'p2']) as JuraganKotaState;
    const p1 = state.players[0]!;
    const wild = makeWild('w1', ['kopi', 'bisnis']);
    // p1 has:
    // - kopi complete set [k1, w1] (2/2) + extra kopi [k2] (1/2)
    // - bisnis incomplete [b1] (1/2)
    // - pasar complete [pa1, pa2, pa3] (3/3)
    // Moving w1 from kopi -> bisnis should:
    //   1) consolidate kopi [k1] + [k2] -> complete kopi [k1, k2] (2/2)
    //   2) complete bisnis [b1, w1] (2/2)
    //   3) combined with pasar (3/3) => 3 complete distinct sets => instant win!
    p1.properties = [
      { color: 'kopi', cards: [makeProp('k1', 'kopi'), wild] },
      { color: 'kopi', cards: [makeProp('k2', 'kopi')] },
      { color: 'bisnis', cards: [makeProp('b1', 'bisnis')] },
      {
        color: 'pasar',
        cards: [makeProp('pa1', 'pasar'), makeProp('pa2', 'pasar'), makeProp('pa3', 'pasar')],
      },
    ];

    const res = engine.handleAction(state, 'p1', {
      type: 'jk:moveWildcard',
      payload: { cardId: 'w1', toColor: 'bisnis' },
    });

    const kopiSets = res.newState.players[0]!.properties.filter((s) => s.color === 'kopi');
    expect(kopiSets).toHaveLength(1);
    expect(kopiSets[0]?.cards.map((c) => c.id)).toEqual(['k1', 'k2']);
    expect(res.newState.winner).toBe('p1');
    expect(res.events.some((e) => e.type === 'gameOver')).toBe(true);
  });
});

describe('P1-3: MinesweeperEngine.removePlayer chainActive', () => {
  it('clears chainActive when active player is removed in 3-player tantangan mode, preserves when non-active leaves', () => {
    const engine = new MinesweeperEngine();
    const state = engine.createInitialState(['p1', 'p2', 'p3']);
    engine.handleAction(state, 'p1', {
      type: 'config',
      payload: { difficulty: 'mudah', mode: 'tantangan' },
    });
    // First safe reveal activates chainActive on p1 (turn 0)
    engine.handleAction(state, 'p1', { type: 'reveal', payload: { row: 0, col: 0 } });
    expect(state.chainActive).toBe(true);
    expect(state.currentTurn).toBe(0);

    // Non-active player p3 leaves while 2 players remain -> chainActive preserved for p1
    const afterP3 = engine.removePlayer(state, 'p3');
    expect(afterP3.playerOrder).toEqual(['p1', 'p2']);
    expect(state.chainActive).toBe(true);

    // Reset to 3-player active chain and remove ACTIVE player p1 -> chainActive MUST clear
    const state2 = engine.createInitialState(['p1', 'p2', 'p3']);
    engine.handleAction(state2, 'p1', {
      type: 'config',
      payload: { difficulty: 'mudah', mode: 'tantangan' },
    });
    engine.handleAction(state2, 'p1', { type: 'reveal', payload: { row: 0, col: 0 } });
    expect(state2.chainActive).toBe(true);

    const afterP1 = engine.removePlayer(state2, 'p1');
    expect(afterP1.playerOrder).toEqual(['p2', 'p3']);
    expect(state2.currentTurn).toBe(0);
    expect(state2.chainActive).toBe(false);
  });
});

describe('P1-4: Spectator cleanup & empty finished room DoS cap', () => {
  it('releases spectators when last player leaves an emptied finished room', async () => {
    const host = connect();
    const p2 = connect();
    const spec = connect();
    await Promise.all([host, p2, spec].map(waitForConnect));

    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'P1-4 Spec',
      nickname: 'H',
      color: '#FF9BB5',
      emoji: '🦊',
    });
    const room = created.room!;
    createdRoomIds.push(room.id);
    await emitAck<RoomAck>(p2, 'room:join', {
      pin: room.pin,
      nickname: 'P2',
      color: '#A8D8EA',
      emoji: '🐢',
    });
    p2.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'snakes-ladders' });
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'snakes-ladders');

    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id));

    const specAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(specAck.ok).toBe(true);
    expect(getSpectatorCount(room.id)).toBe(1);

    // Simulate match finishing with 1 player remaining (p2 left during play -> forfeit finished)
    await emitAck(p2, 'room:leave');
    await waitForCondition(() => getRoom(room.id)?.state === 'finished');

    // Now the LAST player (host) leaves the finished room -> room preserved as empty waiting,
    // AND spectators MUST receive spectate:ended ('Permainan kembali ke lobby')
    let endedReason = '';
    spec.on('spectate:ended', (d) => {
      endedReason = d.reason;
    });
    await emitAck(host, 'room:leave');

    await waitForCondition(() => endedReason === 'Permainan kembali ke lobby');
    expect(getSpectatorCount(room.id)).toBe(0);
    expect(getEmptyRoomSince(room.id)).toBeDefined();
  });

  it('tracks EMPTY_ROOM_SINCE, sweeps after EMPTY_ROOM_TTL_MS, cleans PENDING_EXITS on deleteRoom, and evicts oldest empty room at MAX_ROOMS', () => {
    const r = createRoomDomain(
      { name: 'EmptyTTL', nickname: 'Host', color: '#FF9BB5', emoji: '🦊' },
      'e-host',
    );
    setRoomState(r.id, 'finished');
    const leaveRes = leaveRoom('e-host');
    expect(leaveRes).toEqual({ roomId: r.id, wasFinishedEmptied: true });
    const since = getEmptyRoomSince(r.id);
    expect(typeof since).toBe('number');

    // Within TTL -> survives sweep
    sweepRooms(since! + EMPTY_ROOM_TTL_MS - 1_000);
    expect(getRoom(r.id)).toBeDefined();

    // Past TTL -> swept
    sweepRooms(since! + EMPTY_ROOM_TTL_MS + 1_000);
    expect(getRoom(r.id)).toBeUndefined();
    expect(getEmptyRoomSince(r.id)).toBeUndefined();

    // joinRoom clears EMPTY_ROOM_SINCE
    const r2 = createRoomDomain(
      { name: 'RejoinClear', nickname: 'H2', color: '#FF9BB5', emoji: '🦊' },
      'e-host2',
    );
    setRoomState(r2.id, 'finished');
    leaveRoom('e-host2');
    expect(getEmptyRoomSince(r2.id)).toBeDefined();
    const joined = joinRoom(r2.pin, { nickname: 'Returner', color: '#A8D8EA', emoji: '🐢' }, 'e-ret');
    expect(joined.ok).toBe(true);
    expect(getEmptyRoomSince(r2.id)).toBeUndefined();

    // deleteRoom cleans PENDING_EXITS for that room
    const r3 = createRoomDomain(
      { name: 'PendingClean', nickname: 'H3', color: '#FF9BB5', emoji: '🦊' },
      'e-host3',
    );
    markPendingExit('e-host3', r3, r3.players[0]!);
    deleteRoom(r3.id);
    expect(takePendingExitByNickname(r3.id, 'H3')).toBeUndefined();

    // Clean up before MAX_ROOMS test
    deleteRoom(r2.id);

    // Fill up to MAX_ROOMS with 1 emptied finished room (oldest) and MAX_ROOMS-1 active rooms
    const victim = createRoomDomain(
      { name: 'OldestEmpty', nickname: 'V', color: '#FF9BB5', emoji: '🦊' },
      'cap-victim',
    );
    setRoomState(victim.id, 'finished');
    leaveRoom('cap-victim');

    for (let i = 0; i < MAX_ROOMS - 1; i++) {
      createRoomDomain(
        { name: `Fill ${i}`, nickname: `U${i}`, color: '#FF9BB5', emoji: '🦊' },
        `cap-u-${i}`,
      );
    }
    expect(listRooms().length).toBe(MAX_ROOMS);

    // Creating one more room must evict the oldest empty room and succeed!
    const newcomer = createRoomDomain(
      { name: 'Newcomer', nickname: 'New', color: '#FF9BB5', emoji: '🦊' },
      'cap-new',
    );
    expect(getRoom(victim.id)).toBeUndefined();
    expect(getRoom(newcomer.id)).toBeDefined();
    expect(listRooms().length).toBe(MAX_ROOMS);

    // Now all MAX_ROOMS rooms are non-empty -> creating another must throw
    expect(() =>
      createRoomDomain(
        { name: 'Overflow', nickname: 'Over', color: '#FF9BB5', emoji: '🦊' },
        'cap-over',
      ),
    ).toThrow('Server sedang penuh, coba lagi nanti');
  });
});

describe('P1-5: Proxy-aware IP rate limiting & managed sweeper', () => {
  const makeFakeSocket = (
    address: string,
    headers: Record<string, string | string[] | undefined> = {},
  ): Pick<GameSocket, 'handshake'> =>
    ({
      handshake: {
        address,
        headers,
      },
    }) as unknown as Pick<GameSocket, 'handshake'>;

  it('clientIpKey respects VITEST bypass, TRUST_PROXY headers, and NODE_ENV loopback rules', () => {
    // VITEST bypass
    expect(clientIpKey(makeFakeSocket('203.0.113.10'), { VITEST: 'true' })).toBeNull();

    // TRUST_PROXY=false ignores spoofed proxy headers
    const spoofed = makeFakeSocket('198.51.100.7', {
      'cf-connecting-ip': '203.0.113.99',
      'x-forwarded-for': '203.0.113.88',
    });
    expect(clientIpKey(spoofed, { TRUST_PROXY: 'false', NODE_ENV: 'production' })).toBe('198.51.100.7');

    // TRUST_PROXY=false skips loopback in non-production, keeps it in production
    expect(clientIpKey(makeFakeSocket('127.0.0.1'), { TRUST_PROXY: 'false', NODE_ENV: 'development' })).toBeNull();
    expect(clientIpKey(makeFakeSocket('::ffff:127.0.0.1'), { TRUST_PROXY: 'false', NODE_ENV: 'development' })).toBeNull();
    expect(clientIpKey(makeFakeSocket('127.0.0.1'), { TRUST_PROXY: 'false', NODE_ENV: 'production' })).toBe('127.0.0.1');

    // TRUST_PROXY=true prefers cf-connecting-ip
    expect(
      clientIpKey(
        makeFakeSocket('127.0.0.1', {
          'cf-connecting-ip': '203.0.113.42',
          'x-forwarded-for': '198.51.100.1, 10.0.0.1',
        }),
        { TRUST_PROXY: 'true', NODE_ENV: 'production' },
      ),
    ).toBe('203.0.113.42');

    // TRUST_PROXY=true falls back to first valid IP in x-forwarded-for
    expect(
      clientIpKey(
        makeFakeSocket('127.0.0.1', {
          'cf-connecting-ip': 'not-an-ip',
          'x-forwarded-for': 'garbage, 198.51.100.25, 10.0.0.1',
        }),
        { TRUST_PROXY: '1', NODE_ENV: 'production' },
      ),
    ).toBe('198.51.100.25');
  });

  it('bounds rateBuckets at MAX_RATE_BUCKETS, sweeps expired entries by expiresAt, and manages sweeper lifecycle', () => {
    sweepRateBuckets(Date.now() + 10 * 60_000);
    expect(getRateBucketCount()).toBe(0);

    expect(allowEvent('short:k1', 1, 1_000)).toBe(true);
    expect(allowEvent('long:k2', 1, 120_000)).toBe(true);
    expect(getRateBucketCount()).toBe(2);

    // Sweep at +5s: short expires, long stays
    sweepRateBuckets(Date.now() + 5_000);
    expect(getRateBucketCount()).toBe(1);

    // Clear all socket prefixes including new P1-6 prefixes
    for (const prefix of ['select', 'ready', 'start', 'rematch', 'return']) {
      expect(allowEvent(`${prefix}:sock-clean`, 1, 60_000)).toBe(true);
      expect(allowEvent(`${prefix}:sock-clean`, 1, 60_000)).toBe(false);
    }
    clearRateLimitsForSocket('sock-clean');
    for (const prefix of ['select', 'ready', 'start', 'rematch', 'return']) {
      expect(allowEvent(`${prefix}:sock-clean`, 1, 60_000)).toBe(true);
    }

    // Cap at MAX_RATE_BUCKETS by evicting oldest keys
    sweepRateBuckets(Date.now() + 10 * 60_000);
    for (let i = 0; i < MAX_RATE_BUCKETS + 25; i++) {
      allowEvent(`cap:${i}`, 5, 60_000);
    }
    expect(getRateBucketCount()).toBe(MAX_RATE_BUCKETS);

    // Managed sweeper start/stop
    startRateBucketSweeper();
    stopRateBucketSweeper();
    startRateBucketSweeper();
    stopAllSweepers();
  });
});

describe('P1-6: toggleReady guard, socket event rate limits, /api/rooms/public cache+throttle, and PORT validation', () => {
  it('toggleReady returns null when room.state !== waiting', () => {
    const room = createRoomDomain(
      { name: 'ReadyGuard', nickname: 'Host', color: '#FF9BB5', emoji: '🦊' },
      'rg-host',
    );
    expect(toggleReady('rg-host', true)).not.toBeNull();
    expect(room.players[0]?.isReady).toBe(true);

    setRoomState(room.id, 'playing');
    expect(toggleReady('rg-host', false)).toBeNull();
    expect(room.players[0]?.isReady).toBe(true);

    setRoomState(room.id, 'finished');
    expect(toggleReady('rg-host', false)).toBeNull();
    expect(room.players[0]?.isReady).toBe(true);
  });

  it('rate-limits game:start, game:rematch, room:returnToLobby (5/10s) and player:ready, game:select (15/10s)', async () => {
    const host = connect();
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'RateLimitRoom',
      nickname: 'Host',
      color: '#FF9BB5',
      emoji: '🦊',
    });
    const room = created.room!;
    createdRoomIds.push(room.id);

    // player:ready: 15/10s -> 20 emits produce at most 15 player:update broadcasts
    let readyUpdates = 0;
    host.on('player:update', () => {
      readyUpdates++;
    });
    for (let i = 0; i < 20; i++) {
      host.emit('player:ready', { ready: i % 2 === 0 });
    }
    await new Promise((r) => setTimeout(r, 200));
    expect(readyUpdates).toBe(15);

    // game:select: 15/10s -> 20 emits produce at most 15 room:state broadcasts
    let selectUpdates = 0;
    host.on('room:state', () => {
      selectUpdates++;
    });
    for (let i = 0; i < 20; i++) {
      host.emit('game:select', { gameType: i % 2 === 0 ? 'hangman' : 'snakes-ladders' });
    }
    await new Promise((r) => setTimeout(r, 200));
    expect(selectUpdates).toBe(15);

    // game:start: 5/10s -> 6th emit gets rate-limit error
    const errors: string[] = [];
    host.on('room:error', (e) => errors.push(e.message));
    for (let i = 0; i < 6; i++) host.emit('game:start');
    await waitForCondition(() => errors.length >= 6);
    expect(errors[5]).toContain('Terlalu banyak percobaan');

    // game:rematch: 5/10s -> 6th emit gets rate-limit error
    errors.length = 0;
    for (let i = 0; i < 6; i++) host.emit('game:rematch');
    await waitForCondition(() => errors.length >= 6);
    expect(errors[5]).toContain('Terlalu banyak percobaan');

    // room:returnToLobby: 5/10s -> 6th emit gets rate-limit error
    errors.length = 0;
    for (let i = 0; i < 6; i++) host.emit('room:returnToLobby');
    await waitForCondition(() => errors.some((m) => m.includes('Terlalu banyak percobaan')));
  });

  it('caches GET /api/rooms/public for 250ms and enforces IP rate limit (429)', () => {
    let clock = 10_000;
    const listSpy = vi.fn((): PublicRoomSummary[] => [
      {
        pin: '123456',
        name: 'Cached',
        gameType: 'hangman',
        hostNickname: 'Host',
        playerCount: 1,
        botCount: 0,
        maxPlayers: 4,
        spectatorCount: 0,
        state: 'waiting',
        joinable: true,
        spectatable: false,
        createdAt: clock,
      },
    ]);

    const handler = createPublicRoomsHandler({
      listRoomsFn: listSpy,
      cacheTtlMs: 250,
      maxRequests: 3,
      windowMs: 60_000,
      nowFn: () => clock,
    });

    const invoke = (ip: string) => {
      const status = vi.fn().mockReturnThis();
      const json = vi.fn().mockReturnThis();
      const send = vi.fn().mockReturnThis();
      const setHeader = vi.fn();
      const req = {
        ip,
        headers: {},
        socket: { remoteAddress: ip },
      } as unknown as Request;
      const res = { status, json, send, setHeader } as unknown as Response;
      handler(req, res, vi.fn() as unknown as NextFunction);
      return { status, json, send };
    };

    // 1st call populates cache
    const r1 = invoke('203.0.113.50');
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(r1.send).toHaveBeenCalledTimes(1);

    // 2nd call within 250ms hits cache
    clock += 100;
    const r2 = invoke('203.0.113.50');
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(r2.send).toHaveBeenCalledTimes(1);

    // 3rd call after 250ms refreshes cache
    clock += 200;
    const r3 = invoke('203.0.113.50');
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(r3.send).toHaveBeenCalledTimes(1);

    // 4th call from same IP exceeds maxRequests=3 -> HTTP 429
    const r4 = invoke('203.0.113.50');
    expect(r4.status).toHaveBeenCalledWith(429);
    expect(r4.json).toHaveBeenCalledWith({ error: 'Terlalu banyak permintaan. Coba lagi nanti.' });
  });

  it('parseServerPort validates integer range 1-65535 and fails fast on invalid input', () => {
    expect(parseServerPort(undefined)).toBe(3001);
    expect(parseServerPort('')).toBe(3001);
    expect(parseServerPort('1')).toBe(1);
    expect(parseServerPort('8080')).toBe(8080);
    expect(parseServerPort('65535')).toBe(65535);

    for (const bad of ['0', '-1', '65536', '99999', 'abc', '3001.5', '3001px']) {
      expect(() => parseServerPort(bad)).toThrow(/Invalid PORT/);
    }
  });
});

describe('P1-7: safeHandler ack fallback', () => {
  it('invokes trailing ack callback with error and emits room:error when wrapped handler throws', () => {
    const emit = vi.fn();
    const fakeSocket = { emit } as unknown as GameSocket;
    const ack = vi.fn();

    const wrapped = safeHandler('test:boom', fakeSocket, (_payload: unknown, _cb: unknown) => {
      throw new Error('simulated crash');
    });

    expect(() => wrapped({ foo: 'bar' }, ack)).not.toThrow();
    expect(ack).toHaveBeenCalledWith({ ok: false, error: 'Terjadi kesalahan internal' });
    expect(emit).toHaveBeenCalledWith('room:error', { message: 'Terjadi kesalahan internal' });
  });

  it('survives even if the ack callback itself throws during fallback', () => {
    const emit = vi.fn();
    const fakeSocket = { emit } as unknown as GameSocket;
    const badAck = vi.fn(() => {
      throw new Error('ack blew up');
    });

    const wrapped = safeHandler('test:badAck', fakeSocket, (_cb: unknown) => {
      throw new Error('handler blew up');
    });

    expect(() => wrapped(badAck)).not.toThrow();
    expect(badAck).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('room:error', { message: 'Terjadi kesalahan internal' });
  });
});

describe('P1-9: SeaBattleEngine validates fleet readiness before mutating grid', () => {
  it('does not mutate target grid when opponent ships array is empty', () => {
    const engine = new SeaBattleEngine();
    const state = engine.createInitialState(['p1', 'p2']) as SeaBattleState;
    state.phase = 'playing';
    state.grid2[2]![3] = 'S';
    // ships2 is intentionally empty []

    const res1 = engine.handleAction(state, 'p1', { type: 'fire', payload: { row: 2, col: 3 } });
    expect(res1.events).toEqual([{ type: 'error', data: { message: 'Fleet not ready' } }]);
    expect(state.grid2[2]![3]).toBe('S');

    const res2 = engine.handleAction(state, 'p1', { type: 'fire', payload: { row: 0, col: 0 } });
    expect(res2.events).toEqual([{ type: 'error', data: { message: 'Fleet not ready' } }]);
    expect(state.grid2[0]![0]).toBe(' ');
  });
});
