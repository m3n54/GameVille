# Fase 2 — Public Rooms, Spectator Mode & Single-Container Deploy Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add real-time Public Rooms discovery with host Privat/Publik toggle, an anti-cheat isolated Spectator Mode (read-only + emoji reactions) generalized via `PER_PLAYER_GAMES` & `stateForSpectator`, and a zero-dependency Single-Container All-in-One Docker deployment setup without altering the existing HF Spaces `Dockerfile`.

**Architecture:** Isolate spectator sockets in a dedicated Socket.IO channel `spec:${roomId}` backed by `server/src/spectators.ts` (O(1) maps, cap 20/room). Replace hardcoded `isSeaBattle` checks with `PER_PLAYER_GAMES` + `stateForSpectator()` inside `broadcaster.ts` so every game (including Fase 3's upcoming card game) broadcasts safe spectator views automatically. Push diff-checked `PublicRoomSummary[]` to `'lobby:watchers'` on room changes. For single-container deploys, Express/Socket.IO runs on public port `3000` and proxies non-API/non-Socket.IO routes to internal Next.js standalone (`127.0.0.1:3002`) via Node's built-in `http.request` when `NEXT_INTERNAL_URL` is set.

**Tech Stack:** TypeScript, Express + Socket.IO 4, Vitest (server), Next.js 14 App Router + React 18 + Tailwind CSS + Framer Motion + `node:test` via `tsx --test` (frontend), Docker (`node:20-alpine`).

**Spec:** [docs/superpowers/specs/2026-12-26-public-rooms-spectator-deploy-design.md](../specs/2026-12-26-public-rooms-spectator-deploy-design.md)

## Global Constraints

- Default room visibility is Private (`isPublic: false`); only the host can toggle visibility (`room:setVisibility`).
- Spectators are strictly read-only + emoji reactions only (`nickname: '👁️ Penonton'`, rate-limited 10/10s); spectators NEVER receive chat messages and CANNOT send `game:action`, `chat:message`, or lobby mutations.
- Anti-cheat for spectators: Sea Battle strips `'S'` from BOTH grids (`myGrid` and `enemyGrid`, `myShips: []`) until `winner != null`; Minesweeper uses `toView` (no `hasBomb`); Hangman uses `toHangmanView` (no `word`).
- Max spectators per room: `MAX_SPECTATORS_PER_ROOM = 20`.
- When a room becomes private, returns to lobby (`room:returnToLobby`), or is deleted/swept, all spectators receive `'spectate:ended'` and are removed from `spec:${roomId}`.
- Root `Dockerfile` (HF Spaces backend-only) MUST NOT be modified.
- Keep dependency graph acyclic: `botRunner.ts` must NOT import `gameService.ts`; `rooms.ts` must NOT import `botRunner.ts` or `gameService.ts`.
- Windows PowerShell 5.1 shell: use `;` instead of `&&`, check `$LASTEXITCODE`.
- All existing 134 server tests and 19 frontend tests must continue passing.

---

### Task 1: Shared Types, Room Visibility & Spectator Store

**Files:**
- Modify: `shared/types.ts`
- Modify: `server/src/rooms.ts`
- Create: `server/src/spectators.ts`
- Create: `server/src/__tests__/public-rooms-store.test.ts`

**Interfaces:**
- Consumes: `maxSlotsForRoom` in `server/src/rooms.ts`
- Produces:
  - `Room.isPublic?: boolean`, `PublicRoomSummary`, `SpectateAck`, and new `ClientToServerEvents` / `ServerToClientEvents` in `shared/types.ts`
  - `setRoomVisibility(hostSocketId: string, isPublic: boolean)` and `listPublicRooms(getSpectatorCount: (roomId: string) => number): PublicRoomSummary[]` in `server/src/rooms.ts`
  - `MAX_SPECTATORS_PER_ROOM`, `spectatorChannel`, `addSpectator`, `removeSpectator`, `getSpectatorCount`, `getSpectatedRoom`, `clearRoomSpectators` in `server/src/spectators.ts`

- [ ] **Step 1: Write the failing test `server/src/__tests__/public-rooms-store.test.ts`**

```ts
import { describe, it, expect, afterEach } from 'vitest';
import {
  createRoom,
  joinRoom,
  setGameType,
  setRoomState,
  setRoomVisibility,
  listPublicRooms,
  deleteRoom,
  addBotToRoom,
} from '../rooms';
import {
  MAX_SPECTATORS_PER_ROOM,
  spectatorChannel,
  addSpectator,
  removeSpectator,
  getSpectatorCount,
  getSpectatedRoom,
  clearRoomSpectators,
} from '../spectators';

const createdRoomIds: string[] = [];

afterEach(() => {
  while (createdRoomIds.length > 0) {
    const id = createdRoomIds.pop();
    if (id) {
      clearRoomSpectators(id);
      deleteRoom(id);
    }
  }
});

describe('Public room visibility & listing', () => {
  it('defaults new rooms to private and allows only host to toggle visibility', () => {
    const room = createRoom({ name: 'Ruang A', nickname: 'Host', color: '#FF6B6B', emoji: '🦊' }, 'h1');
    createdRoomIds.push(room.id);
    expect(room.isPublic).toBe(false);

    joinRoom(room.pin, { nickname: 'Guest', color: '#4ECDC4', emoji: '🐱' }, 'g1');
    expect(setRoomVisibility('g1', true).ok).toBe(false);

    const toggled = setRoomVisibility('h1', true);
    expect(toggled.ok).toBe(true);
    expect(room.isPublic).toBe(true);
  });

  it('lists only public rooms with connected humans, sorted joinable first then playerCount desc', () => {
    const priv = createRoom({ name: 'Privat', nickname: 'H0', color: '#FF6B6B', emoji: '🦊' }, 'h0');
    const pubPlaying = createRoom({ name: 'Playing', nickname: 'H1', color: '#FF6B6B', emoji: '🦊' }, 'h1');
    const pubSmall = createRoom({ name: 'Small', nickname: 'H2', color: '#FF6B6B', emoji: '🦊' }, 'h2');
    const pubBigger = createRoom({ name: 'Bigger', nickname: 'H3', color: '#FF6B6B', emoji: '🦊' }, 'h3');
    createdRoomIds.push(priv.id, pubPlaying.id, pubSmall.id, pubBigger.id);

    setRoomVisibility('h1', true);
    setRoomState(pubPlaying.id, 'playing');

    setRoomVisibility('h2', true);
    setRoomVisibility('h3', true);
    addBotToRoom('h3');

    const listed = listPublicRooms((id) => (id === pubPlaying.id ? 3 : 0));
    expect(listed.map((r) => r.name)).toEqual(['Bigger', 'Small', 'Playing']);
    expect(listed[0]?.joinable).toBe(true);
    expect(listed[0]?.botCount).toBe(1);
    expect(listed[2]?.joinable).toBe(false);
    expect(listed[2]?.spectatable).toBe(true);
    expect(listed[2]?.spectatorCount).toBe(3);
  });

  it('enforces maxSlotsForRoom in joinRoom so Sea Battle rejects a 3rd human', () => {
    const room = createRoom({ name: 'SB', nickname: 'H1', color: '#FF6B6B', emoji: '🦊' }, 'h1');
    createdRoomIds.push(room.id);
    setGameType('h1', 'sea-battle');
    addBotToRoom('h1');
    const res = joinRoom(room.pin, { nickname: 'Extra', color: '#4ECDC4', emoji: '🐱' }, 'g1');
    expect(res.ok).toBe(false);
  });
});

describe('Spectator store', () => {
  it('tracks add/remove/count O(1), enforces cap 20, and clears by room', () => {
    const roomId = 'room-spec-test';
    expect(spectatorChannel(roomId)).toBe('spec:room-spec-test');

    for (let i = 0; i < MAX_SPECTATORS_PER_ROOM; i++) {
      const r = addSpectator(roomId, `s-${i}`);
      expect(r.ok).toBe(true);
    }
    expect(getSpectatorCount(roomId)).toBe(MAX_SPECTATORS_PER_ROOM);
    expect(getSpectatedRoom('s-0')).toBe(roomId);

    const overflow = addSpectator(roomId, 's-overflow');
    expect(overflow.ok).toBe(false);

    const removed = removeSpectator('s-0');
    expect(removed).toEqual({ roomId, count: MAX_SPECTATORS_PER_ROOM - 1 });
    expect(getSpectatedRoom('s-0')).toBeUndefined();

    const cleared = clearRoomSpectators(roomId);
    expect(cleared).toHaveLength(MAX_SPECTATORS_PER_ROOM - 1);
    expect(getSpectatorCount(roomId)).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/public-rooms-store.test.ts`
Expected: FAIL (`setRoomVisibility`, `listPublicRooms`, `../spectators` missing).

- [ ] **Step 3: Update `shared/types.ts`**

Add `isPublic?: boolean;` to `Room`, add `PublicRoomSummary` and `SpectateAck`, and add the 5 client events (`room:setVisibility`, `lobby:watch`, `lobby:unwatch`, `room:spectate`, `room:leaveSpectate`) and 3 server events (`lobby:rooms`, `spectator:count`, `spectate:ended`) per Spec §2.1.

- [ ] **Step 4: Update `server/src/rooms.ts`**

1. Import `PublicRoomSummary` from `./types`.
2. In `createRoom`, set `isPublic: false`.
3. In `joinRoom`, change `if (room.players.length >= 4)` to `if (room.players.length >= maxSlotsForRoom(room))`.
4. Add `setRoomVisibility(hostSocketId: string, isPublic: boolean)` and `listPublicRooms(getSpectatorCount: (roomId: string) => number): PublicRoomSummary[]`:
```ts
export type VisibilityResult = { ok: true; room: Room } | { ok: false; error: string };

export function setRoomVisibility(hostSocketId: string, isPublic: boolean): VisibilityResult {
  const room = findByPlayer(hostSocketId);
  if (!room) return { ok: false, error: 'Kamu belum bergabung di ruang manapun' };
  if (room.hostId !== hostSocketId) return { ok: false, error: 'Hanya host yang bisa mengubah visibilitas ruang' };
  room.isPublic = isPublic;
  return { ok: true, room };
}

export function listPublicRooms(getSpectatorCount: (roomId: string) => number): PublicRoomSummary[] {
  const summaries: PublicRoomSummary[] = [];
  for (const room of ROOMS.values()) {
    if (!room.isPublic) continue;
    if (!room.players.some((p) => !p.isBot && !p.disconnected)) continue;
    const maxPlayers = maxSlotsForRoom(room);
    const botCount = room.players.filter((p) => p.isBot).length;
    const host = room.players.find((p) => p.id === room.hostId) ?? room.players.find((p) => !p.isBot);
    summaries.push({
      pin: room.pin,
      name: room.name,
      gameType: room.gameType,
      hostNickname: host?.nickname ?? 'Host',
      playerCount: room.players.length,
      botCount,
      maxPlayers,
      spectatorCount: getSpectatorCount(room.id),
      state: room.state,
      joinable: room.state === 'waiting' && room.players.length < maxPlayers,
      spectatable: room.state === 'playing' || room.state === 'finished',
      createdAt: room.createdAt,
    });
  }
  summaries.sort(
    (a, b) =>
      Number(b.joinable) - Number(a.joinable) ||
      b.playerCount - a.playerCount ||
      b.createdAt - a.createdAt,
  );
  return summaries;
}
```

- [ ] **Step 5: Create `server/src/spectators.ts`**

```ts
export const MAX_SPECTATORS_PER_ROOM = 20;

const SPECTATORS_BY_ROOM = new Map<string, Set<string>>();
const SOCKET_TO_SPECTATE = new Map<string, string>();

export function spectatorChannel(roomId: string): string {
  return `spec:${roomId}`;
}

export function addSpectator(
  roomId: string,
  socketId: string,
): { ok: true; count: number } | { ok: false; error: string } {
  const existing = SOCKET_TO_SPECTATE.get(socketId);
  if (existing === roomId) {
    return { ok: true, count: getSpectatorCount(roomId) };
  }
  if (existing) {
    removeSpectator(socketId);
  }
  let set = SPECTATORS_BY_ROOM.get(roomId);
  if (!set) {
    set = new Set();
    SPECTATORS_BY_ROOM.set(roomId, set);
  }
  if (set.size >= MAX_SPECTATORS_PER_ROOM) {
    return { ok: false, error: `Penonton sudah penuh (maksimal ${MAX_SPECTATORS_PER_ROOM})` };
  }
  set.add(socketId);
  SOCKET_TO_SPECTATE.set(socketId, roomId);
  return { ok: true, count: set.size };
}

export function removeSpectator(socketId: string): { roomId: string; count: number } | null {
  const roomId = SOCKET_TO_SPECTATE.get(socketId);
  if (!roomId) return null;
  SOCKET_TO_SPECTATE.delete(socketId);
  const set = SPECTATORS_BY_ROOM.get(roomId);
  if (set) {
    set.delete(socketId);
    if (set.size === 0) SPECTATORS_BY_ROOM.delete(roomId);
  }
  return { roomId, count: set?.size ?? 0 };
}

export function getSpectatorCount(roomId: string): number {
  return SPECTATORS_BY_ROOM.get(roomId)?.size ?? 0;
}

export function getSpectatedRoom(socketId: string): string | undefined {
  return SOCKET_TO_SPECTATE.get(socketId);
}

export function clearRoomSpectators(roomId: string): string[] {
  const set = SPECTATORS_BY_ROOM.get(roomId);
  if (!set) return [];
  const socketIds = Array.from(set);
  for (const sid of socketIds) {
    if (SOCKET_TO_SPECTATE.get(sid) === roomId) {
      SOCKET_TO_SPECTATE.delete(sid);
    }
  }
  SPECTATORS_BY_ROOM.delete(roomId);
  return socketIds;
}
```

- [ ] **Step 6: Run tests & typecheck**

Run: `cd server ; npx tsc --noEmit ; npx vitest run src/__tests__/public-rooms-store.test.ts src/__tests__/rooms.test.ts src/__tests__/bot-rooms.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```powershell
git add shared/types.ts server/src/rooms.ts server/src/spectators.ts server/src/__tests__/public-rooms-store.test.ts
git commit -m "feat(rooms): add public room visibility, listing, and spectator store"
```

---

### Task 2: Anti-Cheat Projection Generalization (`PER_PLAYER_GAMES`, `stateForSpectator`, `broadcaster.ts`)

**Files:**
- Modify: `server/src/games/sea-battle.ts`
- Modify: `server/src/broadcaster.ts`
- Modify: `server/src/gameService.ts`
- Modify: `server/src/bots/types.ts`
- Modify: `server/src/bots/botRunner.ts`
- Create: `server/src/__tests__/spectator-projection.test.ts`

**Interfaces:**
- Consumes: `spectatorChannel`, `clearRoomSpectators` from `server/src/spectators.ts`
- Produces:
  - `seaBattleSpectatorView(state: SeaBattleState): SeaBattlePlayerView` in `server/src/games/sea-battle.ts`
  - `PER_PLAYER_GAMES`, `isPerPlayerGame(gameType: string): boolean`, `stateForSpectator(gameType: string, state: unknown): unknown`, `endRoomSpectators(io: IOServer, roomId: string, reason: string): void` in `server/src/gameService.ts`
  - `SpectatorProjector`, `broadcastGameState(...)` in `server/src/broadcaster.ts`

- [ ] **Step 1: Write the failing test `server/src/__tests__/spectator-projection.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { SeaBattleEngine, seaBattleSpectatorView } from '../games/sea-battle';
import { MinesweeperEngine } from '../games/minesweeper';
import { HangmanEngine } from '../games/hangman';
import { isPerPlayerGame, stateForSpectator } from '../gameService';
import type { SeaBattlePlayerView, MinesweeperView, HangmanView } from '../types';

describe('Generalized per-player & spectator anti-cheat projections', () => {
  it('identifies per-player games via PER_PLAYER_GAMES registry', () => {
    expect(isPerPlayerGame('sea-battle')).toBe(true);
    expect(isPerPlayerGame('snakes-ladders')).toBe(false);
    expect(isPerPlayerGame('minesweeper')).toBe(false);
    expect(isPerPlayerGame('hangman')).toBe(false);
  });

  it('strips S markers from BOTH Sea Battle grids for spectators while playing and reveals after game over', () => {
    const engine = new SeaBattleEngine();
    let state = engine.createInitialState(['p1', 'p2']);
    state = engine.handleAction(state, 'p1', { type: 'autoPlace' }).newState;
    state = engine.handleAction(state, 'p2', { type: 'autoPlace' }).newState;

    const specPlaying = stateForSpectator('sea-battle', state) as SeaBattlePlayerView;
    expect(specPlaying.myGrid.flat().includes('S')).toBe(false);
    expect(specPlaying.enemyGrid.flat().includes('S')).toBe(false);
    expect(specPlaying.myShips).toEqual([]);
    expect(specPlaying.enemyShipsPlaced).toBe(5);

    state.winner = 'p1';
    state.phase = 'finished';
    const specFinished = seaBattleSpectatorView(state);
    expect(specFinished.myGrid.flat().includes('S')).toBe(true);
    expect(specFinished.enemyGrid.flat().includes('S')).toBe(true);
  });

  it('never leaks Minesweeper bombs or Hangman secret word to spectators', () => {
    const ms = new MinesweeperEngine();
    let msState = ms.createInitialState(['p1', 'p2']);
    msState = ms.handleAction(msState, 'p1', { type: 'config', payload: { difficulty: 'mudah', mode: 'santai' } }).newState;
    msState = ms.handleAction(msState, 'p1', { type: 'reveal', payload: { row: 0, col: 0 } }).newState;
    const msSpec = stateForSpectator('minesweeper', msState) as MinesweeperView & { grid?: unknown };
    expect(msSpec.grid).toBeUndefined();
    expect(JSON.stringify(msSpec)).not.toContain('hasBomb');

    const hm = new HangmanEngine();
    let hmState = hm.createInitialState(['p1', 'p2']);
    hmState = hm.handleAction(hmState, 'p1', { type: 'config', payload: { language: 'id' } }).newState;
    const hmSpec = stateForSpectator('hangman', hmState) as HangmanView & { word?: string };
    expect(hmSpec.word).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/spectator-projection.test.ts`
Expected: FAIL (`seaBattleSpectatorView`, `isPerPlayerGame`, `stateForSpectator` missing).

- [ ] **Step 3: Add `seaBattleSpectatorView` in `server/src/games/sea-battle.ts`**

```ts
export function seaBattleSpectatorView(state: SeaBattleState): SeaBattlePlayerView {
  const revealAll = state.winner != null;
  return {
    player1Id: state.player1Id,
    player2Id: state.player2Id,
    currentTurn: state.currentTurn,
    phase: state.phase,
    winner: state.winner,
    myGrid: revealAll ? state.grid1.map((row) => [...row]) : stripShips(state.grid1),
    enemyGrid: revealAll ? state.grid2.map((row) => [...row]) : stripShips(state.grid2),
    myShips: [],
    enemySunkShips: countSunk(state.ships2),
    enemyShipsPlaced: state.ships2.length,
  };
}
```

- [ ] **Step 4: Generalize `server/src/broadcaster.ts`**

1. Import `spectatorChannel` from `./spectators`.
2. Export `type SpectatorProjector = (gameType: string, state: unknown) => unknown;`.
3. Add `broadcastGameState(io, instance, projectState, opts: { isPerPlayer: boolean; projectSpectatorState?: SpectatorProjector })`:
   - Sends per-player projected state to human players when `isPerPlayer`, else broadcasts `projectState(...)` to `instance.roomId`.
   - When `projectSpectatorState` is provided, emits `projectSpectatorState(instance.gameType, instance.state)` to `spectatorChannel(instance.roomId)`.
4. Update `broadcastGameOver` and `dispatchEngineEvents` to accept optional `isPerPlayer?: boolean` (default `instance.gameType === 'sea-battle'` for backward compat with any unit test callers) and `projectSpectatorState?: SpectatorProjector`, use `broadcastGameState`, and emit public events (`game:action`, `game:over`) to `io.to(instance.roomId).to(spectatorChannel(instance.roomId))`.

- [ ] **Step 5: Update `server/src/gameService.ts`, `server/src/bots/types.ts`, and `server/src/bots/botRunner.ts`**

1. In `server/src/gameService.ts`:
   - Import `seaBattleSpectatorView` from `./games/sea-battle`, `spectatorChannel` / `clearRoomSpectators` from `./spectators`, and `GameType` from `./types`.
   - Export `PER_PLAYER_GAMES: ReadonlySet<GameType> = new Set(['sea-battle'])`, `isPerPlayerGame(gameType: string)`, `stateForSpectator(gameType: string, state: unknown)`, and `endRoomSpectators(io: IO, roomId: string, reason: string)`.
   - Add `'spectate'` and `'visibility'` to `RATE_PREFIXES`.
   - Pass `isPerPlayer: isPerPlayerGame(instance.gameType)` and `projectSpectatorState: stateForSpectator` in `dispatchEngineEvents`, `broadcastGameOver`, and `triggerBotTurn` deps (`BotRunnerDeps`).
   - Call `endRoomSpectators(io, result.roomId, 'Ruang telah ditutup')` when `processPlayerExit` deletes a room, and pass `io` into `sweepRooms` / `startRoomSweeper(io)` (optional `io` parameter so existing `sweepRooms(now)` tests remain 100% compatible!) to call `endRoomSpectators` on swept rooms.
   - Update `finishImmediateMidGameExit` non-gameOver branch to use `broadcastGameState` + emit `turn` to `io.to(roomId).to(spectatorChannel(roomId))`.
2. In `server/src/bots/types.ts` and `server/src/bots/botRunner.ts`:
   - Add `isPerPlayerGame: (gameType: string) => boolean` and `stateForSpectator: (gameType: string, state: unknown) => unknown` to `BotRunnerDeps`, and pass them into `dispatchEngineEvents` in `botRunner.ts`.

- [ ] **Step 6: Run server typecheck & full test suite**

Run: `cd server ; npx tsc --noEmit ; npm test`
Expected: PASS (all existing 134 tests + new spectator projection tests green).

- [ ] **Step 7: Commit**

```powershell
git add server/src/games/sea-battle.ts server/src/broadcaster.ts server/src/gameService.ts server/src/bots/types.ts server/src/bots/botRunner.ts server/src/__tests__/spectator-projection.test.ts
git commit -m "feat(server): generalize PER_PLAYER_GAMES and anti-cheat spectator broadcasts"
```

---

### Task 3: Socket Handlers for Public Rooms/Spectators & HTTP Introspection

**Files:**
- Modify: `server/src/socketHandlers.ts`
- Modify: `server/src/index.ts`
- Create: `server/src/__tests__/public-spectate.test.ts`

**Interfaces:**
- Consumes: `setRoomVisibility`, `listPublicRooms` (`rooms.ts`); `addSpectator`, `removeSpectator`, `getSpectatorCount`, `getSpectatedRoom`, `spectatorChannel` (`spectators.ts`); `isPerPlayerGame`, `stateForSpectator`, `endRoomSpectators` (`gameService.ts`); `broadcastGameState` (`broadcaster.ts`)
- Produces:
  - Socket events: `room:setVisibility`, `lobby:watch`, `lobby:unwatch`, `room:spectate`, `room:leaveSpectate`, spectator `reaction:send`, diff-checked `broadcastPublicRooms`
  - HTTP `GET /api/rooms/public` and updated `GET /health` in `server/src/index.ts`

- [ ] **Step 1: Write the failing integration test `server/src/__tests__/public-spectate.test.ts`**

```ts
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
    watcher.on('lobby:rooms', (rooms) => { lastRooms = rooms; });
    watcher.emit('lobby:watch');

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
  });

  it('enforces spectator rules, strips Sea Battle ships, blocks actions/chat, allows emoji reactions, and ends on private toggle', async () => {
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

    // Now spectate succeeds with zero leaked 'S' markers
    const specAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(specAck.ok).toBe(true);
    expect(specAck.spectatorCount).toBe(1);
    const view = specAck.gameState as SeaBattlePlayerView;
    expect(view.myGrid.flat().includes('S')).toBe(false);
    expect(view.enemyGrid.flat().includes('S')).toBe(false);
    expect(view.myShips).toEqual([]);

    // Spectator cannot chat or play actions
    let hostGotChat = false;
    host.on('chat:received', () => { hostGotChat = true; });
    spec.emit('chat:message', { text: 'halo' });
    spec.emit('game:action', { type: 'fire', payload: { row: 0, col: 0 } });

    // Spectator CAN send emoji reactions
    let hostReaction: { nickname: string; emoji: string } | null = null;
    host.on('reaction:received', (r) => { hostReaction = r; });
    spec.emit('reaction:send', { emoji: '🔥' });
    await waitForCondition(() => hostReaction !== null);
    expect(hostReaction).toMatchObject({ nickname: '👁️ Penonton', emoji: '🔥' });
    expect(hostGotChat).toBe(false);

    // Host flips back to private -> spectator gets spectate:ended and count drops to 0
    let endedReason = '';
    spec.on('spectate:ended', (d) => { endedReason = d.reason; });
    await emitAck(host, 'room:setVisibility', { isPublic: false });
    await waitForCondition(() => endedReason.length > 0);
    expect(getSpectatorCount(room.id)).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/public-spectate.test.ts`
Expected: FAIL (events not yet registered).

- [ ] **Step 3: Wire Public Rooms & Spectator handlers in `server/src/socketHandlers.ts`**

1. Import `setRoomVisibility`, `listPublicRooms` from `./rooms`; `addSpectator`, `removeSpectator`, `getSpectatorCount`, `getSpectatedRoom`, `spectatorChannel` from `./spectators`; `isPerPlayerGame`, `stateForSpectator`, `endRoomSpectators` from `./gameService`; `broadcastGameState` from `./broadcaster`.
2. Add diff-checked `broadcastPublicRooms(io)` helper scoped inside `registerSocketHandlers(io)` (tracking `let lastPublicRoomsJson = '';` and emitting to `'lobby:watchers'` only on change, or always sending current list directly on `lobby:watch`).
3. Register `'lobby:watch'`, `'lobby:unwatch'`, `'room:setVisibility'`, `'room:spectate'`, `'room:leaveSpectate'`.
4. Update `'reaction:send'` to allow both players (`findByPlayer`) and spectators (`getSpectatedRoom`, using `nickname: '👁️ Penonton'`) and emit to `io.to(roomId).to(spectatorChannel(roomId))` (using `socket.to(roomId).to(spectatorChannel(roomId))` so sender doesn't get echoed twice — or check how `EmojiReactions` expects it; currently `socket.to(room).emit` excludes sender, so `socket.to(roomId).to(spectatorChannel(roomId)).emit` preserves exact existing behavior!).
5. Update `'room:returnToLobby'` to call `endRoomSpectators(io, room.id, 'Permainan kembali ke lobby')` and `broadcastPublicRooms(io)`.
6. Update `launchGame` to emit `'game:started'`, `broadcastGameState(...)` (with `isPerPlayer` & `stateForSpectator`), and opening `'turn'` to `io.to(roomData.id).to(spectatorChannel(roomData.id))`, plus call `broadcastPublicRooms(io)`.
7. Update `game:action` `dispatchEngineEvents` options to pass `isPerPlayer: isPerPlayerGame(instance.gameType)` and `projectSpectatorState: stateForSpectator`, and call `broadcastPublicRooms(io)` on `onAfterGameOver`.
8. Call `broadcastPublicRooms(io)` after room create, join, leave, disconnect, `bot:add`, `bot:remove`, `game:select`, `game:rematch`, `room:spectate`, `room:leaveSpectate`.
9. In `disconnect`: also call `const removedSpec = removeSpectator(socket.id);` and if present, emit `'spectator:count'` to `io.to(removedSpec.roomId).to(spectatorChannel(removedSpec.roomId))` and call `broadcastPublicRooms(io)`.
10. Update `player:update` broadcasts in `room:join`, `bot:add`, `bot:remove`, `restoreMidGameSeat`, and `processPlayerExit` to also reach `spectatorChannel(room.id)` where appropriate (or keep `io.to(room.id).to(spectatorChannel(room.id))` on mid-game updates).

- [ ] **Step 4: Add `GET /api/rooms/public` and room count on `GET /health` in `server/src/index.ts`**

Import `listPublicRooms`, `listRooms` from `./rooms` and `getSpectatorCount` from `./spectators`:
```ts
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', rooms: listRooms().length });
});

app.get('/api/rooms/public', (_req, res) => {
  res.json(listPublicRooms(getSpectatorCount));
});
```
Also pass `io` to `startRoomSweeper(io)` in `server/src/index.ts`.

- [ ] **Step 5: Run server typecheck, build & full test suite**

Run: `cd server ; npx tsc --noEmit ; npm run build ; npm test`
Expected: PASS (all existing + new public/spectator tests green).

- [ ] **Step 6: Commit**

```powershell
git add server/src/socketHandlers.ts server/src/index.ts server/src/__tests__/public-spectate.test.ts
git commit -m "feat(server): wire public rooms watcher, spectator socket handlers, and public rooms API"
```

---

### Task 4: Frontend Same-Origin Socket, Public Room Utils & `useRoom` Spectator State

**Files:**
- Modify: `frontend/src/lib/socket.ts`
- Create: `frontend/src/lib/publicRoomUtils.ts`
- Modify: `frontend/src/lib/roomStore.ts`
- Modify: `frontend/src/hooks/useRoom.ts`
- Create: `frontend/src/__tests__/public-spectate-ui.test.ts`

**Interfaces:**
- Consumes: `PublicRoomSummary`, `SpectateAck`, `GameType`, `Room` from `@/types`
- Produces:
  - `resolveServerUrl(envUrl?: string, windowOrigin?: string): string` in `frontend/src/lib/socket.ts`
  - `formatGameName(gameType: GameType | null): string`, `formatRoomStatus(state: Room['state']): string` in `frontend/src/lib/publicRoomUtils.ts`
  - `isSpectator`, `spectatorCount`, `spectateEndedReason`, `setRoomVisibility`, `spectateRoom`, `leaveSpectate` on `useRoom`

- [ ] **Step 1: Write the failing test `frontend/src/__tests__/public-spectate-ui.test.ts`**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveServerUrl } from '../lib/socket';
import { formatGameName, formatRoomStatus } from '../lib/publicRoomUtils';

describe('resolveServerUrl', () => {
  it('resolves same-origin to window origin, respects explicit URLs, and falls back to localhost:3001', () => {
    assert.equal(resolveServerUrl('same-origin', 'https://gameville.example.com'), 'https://gameville.example.com');
    assert.equal(resolveServerUrl('same-origin', undefined), '');
    assert.equal(resolveServerUrl('https://api.example.com', 'https://app.example.com'), 'https://api.example.com');
    assert.equal(resolveServerUrl(undefined, 'https://app.example.com'), 'http://localhost:3001');
  });
});

describe('publicRoomUtils', () => {
  it('formats Indonesian game names and room statuses', () => {
    assert.equal(formatGameName('snakes-ladders'), '🐍 Ular Tangga');
    assert.equal(formatGameName('sea-battle'), '⚓ Sea Battle');
    assert.equal(formatGameName('minesweeper'), '💣 Minesweeper');
    assert.equal(formatGameName('hangman'), '💀 Hangman');
    assert.equal(formatGameName(null), '🎮 Belum Dipilih');

    assert.equal(formatRoomStatus('waiting'), 'Menunggu');
    assert.equal(formatRoomStatus('playing'), 'Sedang Main');
    assert.equal(formatRoomStatus('finished'), 'Selesai');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend ; ..\server\node_modules\.bin\tsx --test src/__tests__/public-spectate-ui.test.ts`
Expected: FAIL (`resolveServerUrl` and `publicRoomUtils` missing).

- [ ] **Step 3: Update `frontend/src/lib/socket.ts` & create `frontend/src/lib/publicRoomUtils.ts`**

In `frontend/src/lib/socket.ts`:
```ts
export function resolveServerUrl(envUrl?: string, windowOrigin?: string): string {
  const trimmed = envUrl?.trim();
  if (trimmed === 'same-origin') return windowOrigin ?? '';
  if (trimmed) return trimmed;
  return 'http://localhost:3001';
}
```
Use `resolveServerUrl(process.env.NEXT_PUBLIC_SERVER_URL, typeof window !== 'undefined' ? window.location.origin : undefined)` inside `getSocket()` and only warn when `!process.env.NEXT_PUBLIC_SERVER_URL && process.env.NODE_ENV === 'production'`.

Create `frontend/src/lib/publicRoomUtils.ts`:
```ts
import type { GameType, Room } from '@/types';

export function formatGameName(gameType: GameType | null): string {
  switch (gameType) {
    case 'snakes-ladders': return '🐍 Ular Tangga';
    case 'hangman': return '💀 Hangman';
    case 'sea-battle': return '⚓ Sea Battle';
    case 'minesweeper': return '💣 Minesweeper';
    default: return '🎮 Belum Dipilih';
  }
}

export function formatRoomStatus(state: Room['state']): string {
  switch (state) {
    case 'waiting': return 'Menunggu';
    case 'playing': return 'Sedang Main';
    case 'finished': return 'Selesai';
  }
}
```

- [ ] **Step 4: Extend `frontend/src/lib/roomStore.ts` & `frontend/src/hooks/useRoom.ts`**

1. In `roomStore.ts`, add `isSpectator: boolean`, `spectatorCount: number`, `spectateEndedReason: string | null` (defaults `false`, `0`, `null`).
2. In `useRoom.ts`:
   - Subscribe to `'spectator:count'` (updates `spectatorCount`) and `'spectate:ended'` (updates `spectateEndedReason: data.reason`).
   - Add `setRoomVisibility(isPublic: boolean)` using `socket.timeout(10_000).emitWithAck('room:setVisibility', { isPublic })`.
   - Add `spectateRoom(pin, onGameState?, onSettled?)` using `socket.timeout(10_000).emit('room:spectate', { pin }, ...)` setting `room`, `myId: null`, `isSpectator: true`, `spectatorCount`, `spectateEndedReason: null`, and invoking `onGameState(res.gameState, turnMeta)`.
   - Add `leaveSpectate()` emitting `'room:leaveSpectate'` and resetting store (`room: null, myId: null, isSpectator: false, spectatorCount: 0, spectateEndedReason: null, error: null`).
   - Clear `isSpectator: false, spectatorCount: 0, spectateEndedReason: null` in `createRoom`, `joinRoom`, `leaveRoom`.

- [ ] **Step 5: Run frontend tests & typecheck**

Run: `cd frontend ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts src/__tests__/public-spectate-ui.test.ts ; npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add frontend/src/lib/socket.ts frontend/src/lib/publicRoomUtils.ts frontend/src/lib/roomStore.ts frontend/src/hooks/useRoom.ts frontend/src/__tests__/public-spectate-ui.test.ts
git commit -m "feat(frontend): add same-origin socket resolution, public room utils, and spectator hooks"
```

---

### Task 5: Frontend Public Rooms Browser, Lobby Toggle & Spectator Mode UI

**Files:**
- Create: `frontend/src/components/lobby/PublicRoomList.tsx`
- Modify: `frontend/src/components/lobby/JoinRoom.tsx`
- Modify: `frontend/src/app/page.tsx`
- Modify: `frontend/src/components/games/sea-battle/SeaBattleContainer.tsx`
- Modify: `frontend/src/app/room/[pin]/page.tsx`

**Interfaces:**
- Consumes: `PublicRoomSummary` (`@/types`), `formatGameName` / `formatRoomStatus` (`@/lib/publicRoomUtils`), `setRoomVisibility` / `spectateRoom` / `leaveSpectate` / `isSpectator` / `spectatorCount` / `spectateEndedReason` (`useRoom`)
- Produces: Complete Landing Page Public Room browser, Lobby Privat/Publik toggle, and read-only + emoji-reaction Spectator Mode UI

- [ ] **Step 1: Create `frontend/src/components/lobby/PublicRoomList.tsx`**

Subscribes to `'lobby:watch'` on connect (and cleans up with `'lobby:unwatch'` on unmount), listens to `'lobby:rooms'`, renders an empty-state hint when no public rooms exist, and renders each room card with name, `formatGameName(r.gameType)`, `formatRoomStatus(r.state)`, player/bot/spectator badges, and either a **Gabung** button (`onSelectJoinPin(r.pin)`) when `r.joinable` or **👁️ Tonton** button (`onSpectate(r.pin)`) when `r.spectatable`.

- [ ] **Step 2: Update `frontend/src/components/lobby/JoinRoom.tsx` and `frontend/src/app/page.tsx`**

1. In `JoinRoom.tsx`, add `useEffect(() => { if (initialPin) setPin(initialPin); }, [initialPin]);` so clicking **Gabung** on a Public Room fills the PIN input immediately.
2. In `frontend/src/app/page.tsx`, hold `selectedPin` state, pass `initialPin={selectedPin}` to `<JoinRoom>`, and render `<Card title="🌐 Ruang Publik"><PublicRoomList socket={socket} connected={connected} onSelectJoinPin={...} onSpectate={(pin) => router.push(\`/room/${pin}?spectate=1\`)} /></Card>` below the Create/Join grid.

- [ ] **Step 3: Update `frontend/src/components/games/sea-battle/SeaBattleContainer.tsx`**

Add `isSpectator?: boolean` prop (default `false`):
- When `isSpectator` is `true`, hide the ship-placement tray/buttons during `phase === 'setup'` and instead show a waiting banner (`⏳ Kedua pemain sedang menempatkan kapal...`), pass `interactive={false}` to both `<Grid>`s, render neutral player labels (`Armada ${formatPlayerLabel(p1, 'Pemain 1')}` and `Armada ${formatPlayerLabel(p2, 'Pemain 2')}`), and show neutral fire feedback (`🔥 ${shooter} mengenai kapal!` / `💨 Tembakan ${shooter} meleset!`).

- [ ] **Step 4: Update `frontend/src/app/room/[pin]/page.tsx`**

1. Wrap the inner page component in `<Suspense>` so `useSearchParams()` is App Router build-safe.
2. Detect `const wantsSpectate = searchParams.get('spectate') === '1';`.
3. When `wantsSpectate` is true (and not already a member), invoke `spectateRoom(pin, ...)` instead of `syncRoom(pin, ...)`.
4. Render a clean `spectateEndedReason` screen with a "← Kembali ke Beranda" button when `'spectate:ended'` arrives.
5. In active game view when `isSpectator`:
   - Render top spectator banner (`👁️ Mode Penonton — Hanya Melihat` + live `👁️ {spectatorCount}` + button `← Keluar Menonton`).
   - Pass `myId={isSpectator ? '__spectator__' : myId}` and `isHost={isSpectator ? false : isHost}` to game containers, and `isSpectator={isSpectator}` to `SeaBattleContainer`.
   - Hide `ChatBox` in the side panel while keeping `EmojiReactions` and "Keluar Menonton" button; in winner modal, show neutral title (`${gameWinner.name} Menang!`) and "← Kembali ke Beranda" (no Rematch / Return to Lobby buttons).
6. In Lobby (`waiting`) view:
   - For Host: render toggle button `room.isPublic ? '🌐 Ruang Publik' : '🔒 Ruang Privat'` calling `setRoomVisibility(!room.isPublic)`.
   - For non-host: render static badge `room.isPublic ? '🌐 Publik' : '🔒 Privat'`.
   - In active game view for players, show a subtle `👁️ {spectatorCount}` badge when `spectatorCount > 0`.

- [ ] **Step 5: Run frontend typecheck, lint & unit tests**

Run: `cd frontend ; npx tsc --noEmit ; npm run lint ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts src/__tests__/public-spectate-ui.test.ts`
Expected: 0 TS errors, 0 ESLint warnings/errors, all tests pass.

- [ ] **Step 6: Commit**

```powershell
git add frontend/src/components/lobby/PublicRoomList.tsx frontend/src/components/lobby/JoinRoom.tsx frontend/src/app/page.tsx frontend/src/components/games/sea-battle/SeaBattleContainer.tsx "frontend/src/app/room/[pin]/page.tsx"
git commit -m "feat(frontend): add public rooms browser, visibility toggle, and spectator UI"
```

---

### Task 6: Single-Container Production Proxy, Docker All-in-One & Deploy Guide

**Files:**
- Modify: `server/src/index.ts`
- Create: `Dockerfile.all-in-one`
- Create: `scripts/start-all-in-one.sh`
- Create: `docker-compose.yml`
- Create: `docs/DEPLOY.md`
- Create: `server/src/__tests__/proxy-cors.test.ts`

**Interfaces:**
- Consumes: `NEXT_INTERNAL_URL` optional env var (unset in dev & HF Spaces)
- Produces:
  - Optional Node `http.request` fallback proxy + single-origin `Host` CORS support in `server/src/index.ts`
  - `Dockerfile.all-in-one`, `scripts/start-all-in-one.sh`, `docker-compose.yml`, `docs/DEPLOY.md` (leaving root `Dockerfile` untouched)

- [ ] **Step 1: Write unit test `server/src/__tests__/proxy-cors.test.ts` for origin helper**

Extract `isOriginAllowed(origin: string, allowedOrigins: readonly string[], requestHost?: string): boolean` into a tiny pure module `server/src/corsConfig.ts` (imported by `server/src/index.ts`) so it is cleanly unit-testable without booting the listening server!

```ts
import { describe, it, expect } from 'vitest';
import { isOriginAllowed } from '../corsConfig';

describe('isOriginAllowed', () => {
  it('allows exact origins and wildcard subdomains', () => {
    const allowed = ['http://localhost:3000', 'https://*.vercel.app'];
    expect(isOriginAllowed('http://localhost:3000', allowed)).toBe(true);
    expect(isOriginAllowed('https://gameville-pr1.vercel.app', allowed)).toBe(true);
    expect(isOriginAllowed('https://evil.com', allowed)).toBe(false);
  });

  it('allows same-host origin when requestHost is provided (all-in-one single-origin mode)', () => {
    const allowed = ['http://localhost:3000'];
    expect(isOriginAllowed('https://play.myvps.id', allowed, 'play.myvps.id')).toBe(true);
    expect(isOriginAllowed('http://192.168.1.10:3000', allowed, '192.168.1.10:3000')).toBe(true);
    expect(isOriginAllowed('https://evil.com', allowed, 'play.myvps.id')).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/proxy-cors.test.ts`
Expected: FAIL (`../corsConfig` does not exist).

- [ ] **Step 3: Create `server/src/corsConfig.ts` & wire optional `NEXT_INTERNAL_URL` proxy in `server/src/index.ts`**

1. Create `server/src/corsConfig.ts` exporting `parseCorsOrigins(raw?: string)` and `isOriginAllowed(origin, allowedOrigins, requestHost?)`.
2. In `server/src/index.ts`:
   - Use `cors((req, cb) => ...)` passing `requestHost = NEXT_INTERNAL_URL ? (first forwarded host or req.headers.host) : undefined`, and mirror in Socket.IO `allowRequest` / `cors` check so single-origin works on any VPS IP, custom domain, or Cloudflare Tunnel without opening cross-origin access.
   - When `NEXT_INTERNAL_URL` is set, mount a final Express fallback middleware forwarding non-`/health`, non-`/api/*`, non-`/socket.io/*` requests to `NEXT_INTERNAL_URL` using Node's built-in `http.request` (streaming status, headers, and body; returning `502 Bad Gateway` safely on upstream error).

- [ ] **Step 4: Create `Dockerfile.all-in-one`, `scripts/start-all-in-one.sh`, `docker-compose.yml`, and `docs/DEPLOY.md`**

- `Dockerfile.all-in-one`: multi-stage `node:20-alpine` (server build + frontend standalone build with `NEXT_PUBLIC_SERVER_URL=same-origin` + production runtime image with `HEALTHCHECK` on `http://127.0.0.1:3000/health`). Verify root `Dockerfile` is untouched (`git diff Dockerfile` empty).
- `scripts/start-all-in-one.sh`: POSIX `#!/bin/sh` with LF line endings (`set -e`), starts Next.js standalone on `127.0.0.1:3002` and Express/Socket.IO on `0.0.0.0:${PORT:-3000}` with `NEXT_INTERNAL_URL=http://127.0.0.1:3002`, traps `TERM`/`INT` to shut down both cleanly.
- `docker-compose.yml`: builds `Dockerfile.all-in-one`, maps `${PORT:-3000}:3000`, `restart: unless-stopped`, healthcheck.
- `docs/DEPLOY.md`: concise Indonesian deployment guide covering Docker Compose on VPS / Oracle Cloud Always Free ARM / homelab + Cloudflare Tunnel, plus existing Vercel + HF Spaces setup.

- [ ] **Step 5: Run full cross-package verification**

Run server checks:
```powershell
cd server ; npx tsc --noEmit ; npm run build ; npm test
```
Run frontend checks:
```powershell
cd frontend ; npx tsc --noEmit ; npm run lint ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts src/__tests__/public-spectate-ui.test.ts
```
Verify root `Dockerfile` untouched: `git diff -- Dockerfile` returns empty.

- [ ] **Step 6: Commit**

```powershell
git add server/src/corsConfig.ts server/src/index.ts server/src/__tests__/proxy-cors.test.ts Dockerfile.all-in-one scripts/start-all-in-one.sh docker-compose.yml docs/DEPLOY.md
git commit -m "feat(deploy): add single-container all-in-one Docker setup and internal Next.js proxy"
```
