import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import type { IOServer } from '../broadcaster';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom } from '../rooms';
import { processExpiredExits, TURN_TIMEOUT_MS } from '../gameService';
import type { Room, Player, SnakesLaddersState, SyncAck } from '../../../shared/types';

// === R1 (audit H-3) integration suite ========================================
// Pre-R1, a mid-game disconnect (page refresh / network blip) spliced the
// player out immediately: room:sync failed for the new socket (reattach only
// covered 'waiting' rooms) and a 1v1 match was forfeited on the spot. These
// tests boot the real handler layer on an ephemeral port and prove:
//   1. disconnect mid-game enters the grace window (flagged player:update, no
//      forfeit) and a fresh socket reclaims the seat via room:sync + nickname,
//   2. the sweeper forfeits the seat once the grace window lapses,
//   3. an explicit room:leave stays immediate (grace only softens LOST
//      connections),
//   4. the seat of a connected player can never be hijacked by a second
//      client claiming the same nickname (no pending exit → refused).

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

// Resolves on the next game:action of the given type, with a hard timeout so a
// missing broadcast fails the test with a clear message instead of hanging.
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

async function createRoom(client: ClientSocket, nickname: string): Promise<{ room: Room; seatToken: string }> {
  const ack = await onceAck<{ ok: boolean; room?: Room; seatToken?: string }>(client, 'room:create', {
    name: `Rejoin Room ${nickname}`,
    nickname,
    color: '#FF9BB5',
    emoji: '🦊',
  });
  expect(ack.ok).toBe(true);
  expect(typeof ack.seatToken).toBe('string');
  const room = ack.room!;
  createdRooms.push(room);
  return { room, seatToken: ack.seatToken! };
}

// Host + joiner in a started snakes-ladders match. Resolves once the opening
// 'turn' broadcast reached the host (playerOrder[0] = host, the room creator).
async function setupSnakesMatch(
  host: ClientSocket,
  joiner: ClientSocket,
  hostNick: string,
  joinerNick: string,
): Promise<{ room: Room; hostToken: string; joinerToken: string }> {
  const { room, seatToken: hostToken } = await createRoom(host, hostNick);
  const joinAck = await onceAck<{ ok: boolean; seatToken?: string }>(joiner, 'room:join', {
    pin: room.pin, nickname: joinerNick, color: '#A8D8EA', emoji: '🐢',
  });
  expect(joinAck.ok).toBe(true);
  expect(typeof joinAck.seatToken).toBe('string');
  host.emit('player:ready', { ready: true });
  joiner.emit('player:ready', { ready: true });
  host.emit('game:select', { gameType: 'snakes-ladders' });
  await new Promise((r) => setTimeout(r, 150));

  const firstTurn = waitForGameAction(host, 'turn');
  host.emit('game:start');
  const turnEvt = await firstTurn;
  expect(turnEvt.nextPlayerId).toBe(host.id);
  return { room, hostToken, joinerToken: joinAck.seatToken! };
}

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer, { cors: { origin: '*' } });
  registerSocketHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as { port: number }).port;
});

afterEach(() => {
  // Rooms live in the module-level ROOMS Map — remove what each test created so
  // tests stay independent. Disconnects against deleted rooms are no-ops
  // (findByPlayer's index-drift cleanup), so afterAll stays safe.
  for (const room of createdRooms.splice(0)) deleteRoom(room.id);
});

afterAll(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  // io.close() also closes the underlying httpServer — closing the httpServer
  // alone never completes while engine sockets stay attached (hook timeout).
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

describe('R1: grace-period disconnect + mid-game rejoin (audit H-3)', () => {
  it('keeps the seat in grace on mid-game disconnect and restores it on room:sync rejoin', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    const { room, joinerToken } = await setupSnakesMatch(host, joiner, 'rj-host', 'rj-joiner');

    const oldJoinerId = joiner.id;
    const flaggedUpdate = new Promise<Player[]>((resolve) => host.once('player:update', resolve));
    joiner.disconnect();
    const flagged = await flaggedUpdate;
    const flaggedJoiner = flagged.find((p) => p.nickname === 'rj-joiner');
    expect(flaggedJoiner?.disconnected).toBe(true);
    expect(flaggedJoiner?.id).toBe(oldJoinerId);

    let gameOverFired = false;
    const overSpy = () => { gameOverFired = true; };
    host.on('game:over', overSpy);
    await new Promise((r) => setTimeout(r, 500));
    expect(gameOverFired).toBe(false);
    host.off('game:over', overSpy);

    // An attacker without the secret seatToken must NOT hijack the grace seat
    // and must NOT consume the pending exit.
    const attacker = connect();
    await waitForConnect(attacker);
    const hijackAck = await onceAck<SyncAck>(attacker, 'room:sync', {
      pin: room.pin, nickname: 'rj-joiner', seatToken: 'wrong-token',
    });
    expect(hijackAck.ok).toBe(false);

    // Legitimate brand-new socket reclaims the seat using nickname + seatToken.
    const rejoiner = connect();
    await waitForConnect(rejoiner);
    const cleanUpdate = new Promise<Player[]>((resolve) => host.once('player:update', resolve));
    const syncAck = await onceAck<SyncAck>(rejoiner, 'room:sync', {
      pin: room.pin, nickname: 'rj-joiner', seatToken: joinerToken,
    });
    expect(syncAck.ok).toBe(true);
    expect(syncAck.gameState).toBeTruthy();
    // Snapshot turn: nobody rolled yet, so the opening turn is still the host's.
    expect(syncAck.turnPlayerId).toBe(host.id);
    // Engine seat renamed to the NEW socket id — no stale reference remains.
    const slState = syncAck.gameState as SnakesLaddersState;
    expect(slState.players.some((p) => p.id === rejoiner.id)).toBe(true);
    expect(slState.players.some((p) => p.id === oldJoinerId)).toBe(false);
    // The room was told the player is back (flag cleared on every client).
    const clean = await cleanUpdate;
    expect(clean.find((p) => p.nickname === 'rj-joiner')?.disconnected).toBeUndefined();

    // The seat is truly alive: host rolls, the turn passes to the restored
    // seat under its NEW id, and the rejoined player's roll produces a
    // diceResult addressed to that id.
    const turnToRejoiner = waitForGameAction(rejoiner, 'turn');
    host.emit('game:action', { type: 'roll' });
    const turnEvt = await turnToRejoiner;
    expect(turnEvt.nextPlayerId).toBe(rejoiner.id);

    const diceForRejoiner = new Promise<Record<string, unknown>>((resolve) =>
      rejoiner.on('game:action', (a) => {
        const evt = a as { type?: string; playerId?: string };
        if (evt.type === 'diceResult' && evt.playerId === rejoiner.id) resolve(evt);
      }),
    );
    rejoiner.emit('game:action', { type: 'roll' });
    const dice = await diceForRejoiner;
    expect(dice.playerId).toBe(rejoiner.id);
    expect(dice.value).toBeGreaterThanOrEqual(1);
    expect(dice.value).toBeLessThanOrEqual(6);
  }, 15_000);

  it('forfeits the match once the grace window expires (processExpiredExits)', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    const { room } = await setupSnakesMatch(host, joiner, 'gx-host', 'gx-joiner');

    const flaggedUpdate = new Promise<Player[]>((resolve) => host.once('player:update', resolve));
    joiner.disconnect();
    await flaggedUpdate; // pending exit registered

    const gameOver = new Promise<{ winnerId: string; winnerName: string }>((resolve) =>
      host.once('game:over', resolve));
    // Drive the sweeper directly with a synthetic clock past the grace window
    // (same pattern as sweepRooms tests — no real 60s wait).
    processExpiredExits(io, Date.now() + 61_000);
    const over = await gameOver;
    expect(over.winnerId).toBe(host.id);
    expect(over.winnerName).toBe('gx-host');

    // Forfeit closes the match: the room is 'finished' for the remaining host.
    const sync = await onceAck<SyncAck>(host, 'room:sync', { pin: room.pin });
    expect(sync.ok).toBe(true);
    expect(sync.room?.state).toBe('finished');
  }, 15_000);

  it('keeps an explicit room:leave immediate mid-game (no grace)', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    await setupSnakesMatch(host, joiner, 'lv-host', 'lv-joiner');

    const gameOver = new Promise<{ winnerId: string; winnerName: string }>((resolve) =>
      host.once('game:over', resolve));
    joiner.emit('room:leave');
    // Must arrive WITHOUT any sweeper call — grace never softens a deliberate
    // "Keluar", only lost connections.
    const over = await gameOver;
    expect(over.winnerId).toBe(host.id);
    expect(over.winnerName).toBe('lv-host');
  }, 15_000);

  it('refuses to hijack the seat of an actively connected player via room:sync', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    const { room } = await setupSnakesMatch(host, joiner, 'hj-host', 'hj-joiner');

    // Match running, NO disconnect happened → no pending exit exists → a third
    // client claiming the joiner's nickname must be refused outright.
    const impostor = connect();
    await waitForConnect(impostor);
    const ack = await onceAck<SyncAck>(impostor, 'room:sync', { pin: room.pin, nickname: 'hj-joiner' });
    expect(ack.ok).toBe(false);
    expect(ack.error).toBe('Kamu bukan anggota ruang ini');

    // The impostor never entered: player list is unchanged.
    const synced = await onceAck<SyncAck>(host, 'room:sync', { pin: room.pin });
    expect(synced.ok).toBe(true);
    expect(synced.room?.players).toHaveLength(2);
  }, 15_000);

  it('refuses waiting-room seat hijack without seatToken and preserves hostId on host reconnect (P0-2)', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    const { room, seatToken: hostToken } = await createRoom(host, 'hr-host');
    await onceAck<{ ok: boolean }>(joiner, 'room:join', {
      pin: room.pin, nickname: 'hr-joiner', color: '#A8D8EA', emoji: '🐢',
    });

    // Impostor without seatToken cannot hijack host in waiting room.
    const impostor = connect();
    await waitForConnect(impostor);
    const badAck = await onceAck<SyncAck>(impostor, 'room:sync', { pin: room.pin, nickname: 'hr-host' });
    expect(badAck.ok).toBe(false);

    // Host reconnects on a new socket with valid seatToken → room.hostId updates.
    const newHost = connect();
    await waitForConnect(newHost);
    const okAck = await onceAck<SyncAck>(newHost, 'room:sync', {
      pin: room.pin, nickname: 'hr-host', seatToken: hostToken,
    });
    expect(okAck.ok).toBe(true);
    expect(okAck.room?.hostId).toBe(newHost.id);

    // Host-only game:select still works after reattach.
    const stateUpdated = new Promise<Room>((resolve) => newHost.once('room:state', resolve));
    newHost.emit('game:select', { gameType: 'hangman' });
    const updated = await stateUpdated;
    expect(updated.gameType).toBe('hangman');
  }, 15_000);

  it('updates room.hostId on mid-game host rejoin so host-only config succeeds (P0-2)', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    const { room, seatToken: hostToken } = await createRoom(host, 'hm-host');
    await onceAck<{ ok: boolean }>(joiner, 'room:join', {
      pin: room.pin, nickname: 'hm-joiner', color: '#A8D8EA', emoji: '🐢',
    });
    host.emit('player:ready', { ready: true });
    joiner.emit('player:ready', { ready: true });
    host.emit('game:select', { gameType: 'minesweeper' });
    await new Promise((r) => setTimeout(r, 150));

    const started = new Promise<string>((resolve) => joiner.once('game:started', resolve));
    host.emit('game:start');
    expect(await started).toBe('minesweeper');

    // Host drops mid-game (in config phase) and reconnects on a new socket.
    const flaggedUpdate = new Promise<Player[]>((resolve) => joiner.once('player:update', resolve));
    host.disconnect();
    await flaggedUpdate;

    const newHost = connect();
    await waitForConnect(newHost);
    const syncAck = await onceAck<SyncAck>(newHost, 'room:sync', {
      pin: room.pin, nickname: 'hm-host', seatToken: hostToken,
    });
    expect(syncAck.ok).toBe(true);
    expect(syncAck.room?.hostId).toBe(newHost.id);

    // Host-only config action must now succeed instead of failing hostId check.
    const gameStart = waitForGameAction(newHost, 'gameStart');
    newHost.emit('game:action', { type: 'config', payload: { difficulty: 'mudah', mode: 'santai', bombMode: 'fixed' } });
    const evt = await gameStart;
    expect(evt.firstTurnId).toBe(newHost.id);
  }, 15_000);

  it('broadcasts refreshed turn event with new player ID and timer metadata to surviving client on active-player rejoin', async () => {
    const host = connect();
    const joiner = connect();
    for (const c of [host, joiner]) await waitForConnect(c);
    const { room, hostToken } = await setupSnakesMatch(host, joiner, 'at-host', 'at-joiner');

    // Host is the active player (turn 0). Host disconnects mid-game.
    const flaggedUpdate = new Promise<Player[]>((resolve) => joiner.once('player:update', resolve));
    host.disconnect();
    await flaggedUpdate;

    // Surviving client (joiner) must receive a turn event with the restored
    // socket ID and valid timer metadata when host reconnects via room:sync.
    const newHost = connect();
    await waitForConnect(newHost);
    const turnForJoiner = waitForGameAction(joiner, 'turn');
    const syncAck = await onceAck<SyncAck>(newHost, 'room:sync', {
      pin: room.pin, nickname: 'at-host', seatToken: hostToken,
    });
    expect(syncAck.ok).toBe(true);
    expect(syncAck.turnPlayerId).toBe(newHost.id);

    const turnEvt = await turnForJoiner;
    expect(turnEvt.type).toBe('turn');
    expect(turnEvt.nextPlayerId).toBe(newHost.id);
    expect(turnEvt.turnDurationMs).toBe(TURN_TIMEOUT_MS);
    expect(typeof turnEvt.turnRemainingMs).toBe('number');
    expect(turnEvt.turnRemainingMs as number).toBeGreaterThan(0);
    expect(turnEvt.turnRemainingMs as number).toBeLessThanOrEqual(TURN_TIMEOUT_MS);
  }, 15_000);
});
