# Fase 1 — Generic Bot AI System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a generic, structurally fair (anti-cheat by construction) server-side Bot AI system supporting all 4 existing GameVille games (*Snakes & Ladders*, *Sea Battle*, *Minesweeper*, *Hangman*) with Lobby add/remove bot controls and clean lifecycle management.

**Architecture:** Isolate AI logic in `server/src/bots/` behind a `BotStrategy<TView>` pure-function interface that receives only projected client views (`stateForClient`). A per-room timer scheduler (`botRunner.ts`) executes bot actions through the same authoritative `engine.handleAction` + `dispatchEngineEvents` pipeline used by human players, with zero circular dependency on `gameService.ts` via dependency injection from `gameService.triggerBotTurn`.

**Tech Stack:** TypeScript, Express + Socket.IO 4, Vitest (server), Next.js 14 App Router + React 18 + Tailwind CSS + Framer Motion + `node:test` via `tsx --test` (frontend).

**Spec:** [docs/superpowers/specs/2026-12-26-generic-bot-ai-design.md](../specs/2026-12-26-generic-bot-ai-design.md)

## Global Constraints

- One fair AI profile only (no difficulty/speed settings in Lobby); default delays: 600–900ms for Sea Battle setup, 800–1400ms for regular turns; injectable via `setBotDelayProvider` for deterministic `0ms` tests.
- Anti-cheat by construction: strategies MUST only accept projected views (`SnakesLaddersState`, `SeaBattlePlayerView`, `MinesweeperView`, `HangmanView`), never raw internal engine state (`grid1`/`grid2`, `Cell.hasBomb`, `HangmanExtendedState.word`).
- Host-only manual bot management in `waiting` rooms; bots are always `isBot: true`, `isHost: false`, `isReady: true` (and stay `isReady: true` after rematch / return to lobby).
- Bots never become host; bot-only rooms are deleted immediately; bot turns pause when zero connected humans remain (e.g., sole human refreshing in 60s grace window) and resume upon `restoreMidGameSeat`.
- Keep dependency graph acyclic: `botRunner.ts` must NOT import `gameService.ts`.
- Windows PowerShell 5.1 shell: do not use `&&` / `||` in shell commands; use `;` and check `$LASTEXITCODE`.
- All existing 103 server tests and 16 frontend tests must continue passing without regression.

---

## File Map

| File | Responsibility |
|---|---|
| `shared/types.ts` | Add `isBot?: boolean` to `Player`; add `'bot:add'` and `'bot:remove'` to `ClientToServerEvents`. |
| `server/src/rooms.ts` | `maxSlotsForRoom`, `addBotToRoom`, `removeBotFromRoom`, host-never-bot & bot-only cleanup in `leaveRoom`, preserve bot readiness in `resetRoomForNewGame`/`setGameType`, human-required check in `canStartGame`. |
| `server/src/bots/types.ts` | `BotStrategy<TView>`, `BotDelayPhase`, `BotDelayProvider`, `BotRunnerDeps`. |
| `server/src/bots/strategies/snakesLaddersBot.ts` | Pure strategy for Snakes & Ladders (`roll`). |
| `server/src/bots/strategies/hangmanBot.ts` | Pure strategy for Hangman (ID/EN letter frequency, top-3 random, zero `WORDS` peeking). |
| `server/src/bots/strategies/seaBattleBot.ts` | Pure strategy for Sea Battle (`autoPlace`, line-extension/orthogonal target mode, checkerboard hunt mode). |
| `server/src/bots/strategies/minesweeperBot.ts` | Pure strategy for Minesweeper (center open, single-cell solver, `tantangan` chain `pass`, lowest-risk fallback). |
| `server/src/bots/index.ts` | Strategy registry mapping `GameType` → `BotStrategy`. |
| `server/src/bots/botRunner.ts` | Per-room timer map, `findActionableBotId`, `scheduleBotTurnIfNeeded`, `cancelBotTurn`, `cancelAllBotTurns`, delay provider override, anti-stuck fallback. |
| `server/src/broadcaster.ts` | Skip `player.isBot` in `broadcastPerPlayerState`. |
| `server/src/gameService.ts` | Add `'bot'` to `RATE_PREFIXES`, expose `triggerBotTurn(io, roomId)`, call `cancelBotTurn`/`cancelAllBotTurns` on cleanup & shutdown, trigger bot turns after timeout/mid-game exit. |
| `server/src/socketHandlers.ts` | Register `bot:add` & `bot:remove`, trigger bot turns after `launchGame`, `game:action`, and `restoreMidGameSeat`, cancel bot turns on `onAfterGameOver`. |
| `frontend/src/lib/botUtils.ts` | Pure `getMaxPlayersForGame` and `canAddBot` helpers. |
| `frontend/src/hooks/useRoom.ts` | Add `addBot` and `removeBot` actions to `useRoom`. |
| `frontend/src/components/room/PlayerCard.tsx` | Render `BOT` badge and optional host `✕` remove button. |
| `frontend/src/components/room/PlayerList.tsx` | Render `Pemain (X/maxPlayers)` + `🤖 + Tambah Bot` button and pass remove handler. |
| `frontend/src/app/room/[pin]/page.tsx` | Pass `maxPlayers`, `canManageBots`, `onAddBot`, `onRemoveBot` to `PlayerList`. |

---

### Task 1: Shared Types & Room Bot Lifecycle

**Files:**
- Modify: `shared/types.ts`
- Modify: `server/src/rooms.ts`
- Create: `server/src/__tests__/bot-rooms.test.ts`

**Interfaces:**
- Consumes: `GAME_PLAYER_REQUIREMENTS` from `server/src/games/base.ts`
- Produces:
  - `Player.isBot?: boolean` and `'bot:add'` / `'bot:remove'` in `shared/types.ts`
  - `maxSlotsForRoom(room: Room): number`
  - `addBotToRoom(hostSocketId: string): { ok: true; room: Room; bot: Player } | { ok: false; error: string }`
  - `removeBotFromRoom(hostSocketId: string, botId: string): { ok: true; room: Room } | { ok: false; error: string }`

- [ ] **Step 1: Write the failing test `server/src/__tests__/bot-rooms.test.ts`**

```ts
import { describe, it, expect, afterEach } from 'vitest';
import {
  createRoom,
  joinRoom,
  leaveRoom,
  setGameType,
  canStartGame,
  resetRoomForNewGame,
  getRoom,
  deleteRoom,
  addBotToRoom,
  removeBotFromRoom,
  maxSlotsForRoom,
} from '../rooms';

const createdRoomIds: string[] = [];

afterEach(() => {
  while (createdRoomIds.length > 0) {
    const id = createdRoomIds.pop();
    if (id) deleteRoom(id);
  }
});

function makeRoom(hostSocketId = 'host-1', nickname = 'Menza') {
  const room = createRoom(
    { name: 'Ruang Bot', nickname, color: '#FF6B6B', emoji: '🦊' },
    hostSocketId,
  );
  createdRoomIds.push(room.id);
  return room;
}

describe('Room bot management & lifecycle invariants', () => {
  it('adds a ready bot for host with unique bot id and nickname', () => {
    const room = makeRoom();
    const r1 = addBotToRoom('host-1');
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.bot.id.startsWith('bot:')).toBe(true);
    expect(r1.bot.isBot).toBe(true);
    expect(r1.bot.isHost).toBe(false);
    expect(r1.bot.isReady).toBe(true);
    expect(r1.bot.emoji).toBe('🤖');
    expect(r1.room.players).toHaveLength(2);

    const r2 = addBotToRoom('host-1');
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.bot.nickname).not.toBe(r1.bot.nickname);
  });

  it('rejects bot:add from non-host or when room is full for selected game', () => {
    const room = makeRoom('host-1', 'Host');
    const joined = joinRoom(room.pin, { nickname: 'Guest', color: '#4ECDC4', emoji: '🐱' }, 'guest-1');
    expect(joined.ok).toBe(true);

    const nonHost = addBotToRoom('guest-1');
    expect(nonHost.ok).toBe(false);

    setGameType('host-1', 'sea-battle');
    expect(maxSlotsForRoom(room)).toBe(2);
    const full = addBotToRoom('host-1');
    expect(full.ok).toBe(false);
  });

  it('allows host to remove a bot but rejects removing a human or non-host removal', () => {
    const room = makeRoom('host-1', 'Host');
    const added = addBotToRoom('host-1');
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const removeHuman = removeBotFromRoom('host-1', 'host-1');
    expect(removeHuman.ok).toBe(false);

    const removed = removeBotFromRoom('host-1', added.bot.id);
    expect(removed.ok).toBe(true);
    expect(room.players).toHaveLength(1);
  });

  it('never assigns host to a bot when host leaves and another human exists', () => {
    const room = makeRoom('host-1', 'Host');
    addBotToRoom('host-1');
    joinRoom(room.pin, { nickname: 'Human2', color: '#4ECDC4', emoji: '🐱' }, 'human-2');

    const res = leaveRoom('host-1');
    expect(res.newHost?.id).toBe('human-2');
    expect(res.newHost?.isBot).toBeFalsy();
    expect(room.hostId).toBe('human-2');
  });

  it('deletes the room immediately when the last human leaves and only bots remain', () => {
    const room = makeRoom('host-1', 'Host');
    addBotToRoom('host-1');
    addBotToRoom('host-1');

    const res = leaveRoom('host-1');
    expect(res.roomId).toBe(room.id);
    expect(getRoom(room.id)).toBeUndefined();
  });

  it('keeps bots ready after resetRoomForNewGame and setGameType from finished', () => {
    const room = makeRoom('host-1', 'Host');
    const added = addBotToRoom('host-1');
    expect(added.ok).toBe(true);
    setGameType('host-1', 'snakes-ladders');
    expect(canStartGame(room.id)).toBe(true);

    room.state = 'finished';
    resetRoomForNewGame(room.id);
    const bot = room.players.find((p) => p.isBot);
    const host = room.players.find((p) => p.id === 'host-1');
    expect(bot?.isReady).toBe(true);
    expect(host?.isReady).toBe(false);
    expect(canStartGame(room.id)).toBe(true);
  });

  it('avoids nickname collision when human uses a default bot name', () => {
    makeRoom('host-1', 'Bot Budi');
    const added = addBotToRoom('host-1');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.bot.nickname.toLowerCase()).not.toBe('bot budi');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/bot-rooms.test.ts`
Expected: FAIL (`addBotToRoom`, `removeBotFromRoom`, `maxSlotsForRoom` not exported).

- [ ] **Step 3: Update `shared/types.ts`**

Add `isBot?: boolean;` to `Player` (right after `disconnected?: boolean;`) and add `'bot:add'` / `'bot:remove'` to `ClientToServerEvents`:

```ts
export interface Player {
  id: string;
  nickname: string;
  color: string;
  emoji: string;
  isHost: boolean;
  isReady: boolean;
  joinedAt: number;
  disconnected?: boolean;
  isBot?: boolean;
}
```

In `ClientToServerEvents`:
```ts
  'bot:add': (callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  'bot:remove': (data: { botId: string }, callback?: (ack: { ok: boolean; error?: string }) => void) => void;
```

- [ ] **Step 4: Implement bot lifecycle helpers & invariants in `server/src/rooms.ts`**

1. Import `GAME_PLAYER_REQUIREMENTS` from `./games/base`.
2. Add constants & helpers:
```ts
const BOT_NAMES = ['Bot Budi', 'Bot Sinta', 'Bot Raka', 'Bot Naya', 'Bot Dito', 'Bot Lala'] as const;
const BOT_COLORS = ['#4ECDC4', '#FFE66D', '#A78BFA', '#34D399', '#FB923C', '#60A5FA'] as const;

export function maxSlotsForRoom(room: Room): number {
  return room.gameType ? GAME_PLAYER_REQUIREMENTS[room.gameType].max : 4;
}

export type AddBotResult = { ok: true; room: Room; bot: Player } | { ok: false; error: string };
export type RemoveBotResult = { ok: true; room: Room } | { ok: false; error: string };

export function addBotToRoom(hostSocketId: string): AddBotResult {
  const room = findByPlayer(hostSocketId);
  if (!room) return { ok: false, error: 'Kamu belum bergabung di ruang manapun' };
  if (room.hostId !== hostSocketId) return { ok: false, error: 'Hanya host yang bisa menambah bot' };
  if (room.state !== 'waiting') return { ok: false, error: 'Bot hanya bisa ditambah di lobby' };

  const maxSlots = maxSlotsForRoom(room);
  if (room.players.length >= maxSlots) {
    return { ok: false, error: `Ruang sudah penuh (maksimal ${maxSlots} pemain)` };
  }

  const takenNames = new Set(room.players.map((p) => p.nickname.trim().toLowerCase()));
  let nickname = BOT_NAMES.find((n) => !takenNames.has(n.toLowerCase()));
  if (!nickname) {
    let idx = 1;
    while (takenNames.has(`bot #${idx}`)) idx++;
    nickname = `Bot #${idx}`;
  }

  const takenColors = new Set(room.players.map((p) => p.color.toLowerCase()));
  const color = BOT_COLORS.find((c) => !takenColors.has(c.toLowerCase())) ?? BOT_COLORS[room.players.length % BOT_COLORS.length]!;

  const bot: Player = {
    id: `bot:${uuidv4()}`,
    nickname,
    color,
    emoji: '🤖',
    isHost: false,
    isReady: true,
    isBot: true,
    joinedAt: Date.now(),
  };
  room.players.push(bot);
  return { ok: true, room, bot };
}

export function removeBotFromRoom(hostSocketId: string, botId: string): RemoveBotResult {
  const room = findByPlayer(hostSocketId);
  if (!room) return { ok: false, error: 'Kamu belum bergabung di ruang manapun' };
  if (room.hostId !== hostSocketId) return { ok: false, error: 'Hanya host yang bisa menghapus bot' };
  if (room.state !== 'waiting') return { ok: false, error: 'Bot hanya bisa dihapus di lobby' };

  const idx = room.players.findIndex((p) => p.id === botId && p.isBot);
  if (idx === -1) return { ok: false, error: 'Bot tidak ditemukan' };

  room.players.splice(idx, 1);
  return { ok: true, room };
}
```
3. Update `leaveRoom(socketId)`:
   - After splicing `removed`, check if only bots remain (`room.players.length > 0 && room.players.every((p) => p.isBot)`): if so, delete room from `ROOMS`, `PIN_TO_ROOM`, `clearRoomSeatTokens(room.id)`, and return `{ roomId: room.id }`.
   - When `room.hostId === socketId`, find `const nextHost = room.players.find((p) => !p.isBot);` instead of `room.players[0]`.
4. Update `setGameType` and `resetRoomForNewGame`:
   - `for (const p of room.players) { if (!p.isBot) p.isReady = false; }`
5. Update `canStartGame`:
   - Add `if (!room.players.some((p) => !p.isBot)) return false;`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd server ; npx vitest run src/__tests__/bot-rooms.test.ts src/__tests__/rooms.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 6: Commit**

```powershell
git add shared/types.ts server/src/rooms.ts server/src/__tests__/bot-rooms.test.ts
git commit -m "feat(rooms): add bot player lifecycle and host invariants"
```

---

### Task 2: Bot Strategy Contract + Snakes & Ladders & Hangman Strategies

**Files:**
- Create: `server/src/bots/types.ts`
- Create: `server/src/bots/strategies/snakesLaddersBot.ts`
- Create: `server/src/bots/strategies/hangmanBot.ts`
- Create: `server/src/__tests__/bot-strategies.test.ts`

**Interfaces:**
- Consumes: `GameAction`, `GameType`, `SnakesLaddersState`, `HangmanView`, `TurnTimerMeta` from `../types`; `BaseGame`, `GameInstance` from `../games/base`
- Produces:
  - `BotStrategy<TView>`, `BotDelayPhase`, `BotDelayProvider`, `BotRunnerDeps` in `server/src/bots/types.ts`
  - `snakesLaddersBot: BotStrategy<SnakesLaddersState>`
  - `hangmanBot: BotStrategy<HangmanView>`

- [ ] **Step 1: Write the failing test `server/src/__tests__/bot-strategies.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { snakesLaddersBot } from '../bots/strategies/snakesLaddersBot';
import { hangmanBot } from '../bots/strategies/hangmanBot';
import type { SnakesLaddersState, HangmanView } from '../types';

describe('snakesLaddersBot', () => {
  const baseState: SnakesLaddersState = {
    players: [
      { id: 'human-1', position: 0, color: '#FF6B6B' },
      { id: 'bot:1', position: 0, color: '#4ECDC4' },
    ],
    currentTurn: 1,
    diceValue: null,
    phase: 'rolling',
    snakes: [],
    ladders: [],
    winner: null,
  };

  it('rolls when it is the bot turn and game is active', () => {
    expect(snakesLaddersBot.decideAction(baseState, 'bot:1')).toEqual({ type: 'roll' });
  });

  it('returns null when it is not the bot turn or game already has a winner', () => {
    expect(snakesLaddersBot.decideAction({ ...baseState, currentTurn: 0 }, 'bot:1')).toBeNull();
    expect(snakesLaddersBot.decideAction({ ...baseState, winner: 'human-1' }, 'bot:1')).toBeNull();
  });
});

describe('hangmanBot', () => {
  const baseView: HangmanView = {
    category: 'Hewan',
    language: 'id',
    phase: 'playing',
    wordLength: 5,
    guessedLetters: [],
    correctLetters: [null, null, null, null, null],
    remainingAttempts: 6,
    currentTurn: 1,
    playerOrder: ['human-1', 'bot:1'],
    winner: null,
  };

  it('guesses an unguessed top-frequency Indonesian letter without needing secret word', () => {
    const action = hangmanBot.decideAction(baseView, 'bot:1');
    expect(action?.type).toBe('guess');
    if (action?.type !== 'guess') return;
    expect(['A', 'N', 'E']).toContain(action.payload.letter);
  });

  it('uses English frequency order when language is en and never repeats guessed letters', () => {
    const action = hangmanBot.decideAction(
      { ...baseView, language: 'en', guessedLetters: ['E', 'A', 'R'] },
      'bot:1',
    );
    expect(action?.type).toBe('guess');
    if (action?.type !== 'guess') return;
    expect(['I', 'O', 'T']).toContain(action.payload.letter);
    expect(['E', 'A', 'R']).not.toContain(action.payload.letter);
  });

  it('returns null during config phase, when not bot turn, or when all letters guessed', () => {
    expect(hangmanBot.decideAction({ ...baseView, phase: 'config' }, 'bot:1')).toBeNull();
    expect(hangmanBot.decideAction({ ...baseView, currentTurn: 0 }, 'bot:1')).toBeNull();
    expect(
      hangmanBot.decideAction(
        { ...baseView, guessedLetters: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('') },
        'bot:1',
      ),
    ).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/bot-strategies.test.ts`
Expected: FAIL (modules do not exist).

- [ ] **Step 3: Create `server/src/bots/types.ts`**

```ts
import type { BaseGame, GameInstance } from '../games/base';
import type { GameAction, GameType, TurnTimerMeta } from '../types';
import type { IOServer } from '../broadcaster';

export interface BotStrategy<TView = unknown> {
  gameType: GameType;
  decideAction(view: TView, botId: string): GameAction | null;
}

export type BotDelayPhase = 'setup' | 'turn';
export type BotDelayProvider = (phase: BotDelayPhase) => number;

export interface BotRunnerDeps {
  games: Map<string, GameInstance>;
  engines: Record<string, BaseGame>;
  stateForClient: (gameType: string, state: unknown, forPlayerId?: string) => unknown;
  computeNextTurnId: (instance: GameInstance) => string | null;
  getTurnTimerMeta: (instance: GameInstance, now?: number) => TurnTimerMeta | null;
  evictDisconnectedPlayers: (io: IOServer, roomId: string) => void;
}
```

- [ ] **Step 4: Create `server/src/bots/strategies/snakesLaddersBot.ts`**

```ts
import type { SnakesLaddersState } from '../../types';
import type { BotStrategy } from '../types';

export const snakesLaddersBot: BotStrategy<SnakesLaddersState> = {
  gameType: 'snakes-ladders',
  decideAction(view, botId) {
    if (!view || view.winner !== null) return null;
    const current = view.players[view.currentTurn];
    if (!current || current.id !== botId) return null;
    return { type: 'roll' };
  },
};
```

- [ ] **Step 5: Create `server/src/bots/strategies/hangmanBot.ts`**

```ts
import type { HangmanView } from '../../types';
import type { BotStrategy } from '../types';

const LETTER_FREQ: Record<'id' | 'en', readonly string[]> = {
  id: ['A', 'N', 'E', 'I', 'R', 'T', 'K', 'S', 'U', 'M', 'G', 'L', 'P', 'D', 'O', 'B', 'H', 'J', 'C', 'Y', 'W', 'F', 'V', 'Z', 'X', 'Q'],
  en: ['E', 'A', 'R', 'I', 'O', 'T', 'N', 'S', 'L', 'C', 'U', 'D', 'P', 'M', 'H', 'G', 'B', 'F', 'Y', 'W', 'K', 'V', 'X', 'Z', 'J', 'Q'],
};

export const hangmanBot: BotStrategy<HangmanView> = {
  gameType: 'hangman',
  decideAction(view, botId) {
    if (!view || view.phase !== 'playing' || view.winner !== null) return null;
    if (view.playerOrder[view.currentTurn] !== botId) return null;

    const guessed = new Set(view.guessedLetters.map((l) => l.toUpperCase()));
    const order = LETTER_FREQ[view.language] ?? LETTER_FREQ.id;
    const candidates = order.filter((letter) => !guessed.has(letter));
    if (candidates.length === 0) return null;

    const pool = candidates.slice(0, Math.min(3, candidates.length));
    const letter = pool[Math.floor(Math.random() * pool.length)]!;
    return { type: 'guess', payload: { letter } };
  },
};
```

- [ ] **Step 6: Run test to verify it passes**

Run: `cd server ; npx vitest run src/__tests__/bot-strategies.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```powershell
git add server/src/bots/types.ts server/src/bots/strategies/snakesLaddersBot.ts server/src/bots/strategies/hangmanBot.ts server/src/__tests__/bot-strategies.test.ts
git commit -m "feat(bots): add BotStrategy contract with Snakes & Ladders and Hangman strategies"
```

---

### Task 3: Sea Battle & Minesweeper Fair Strategies + Strategy Registry

**Files:**
- Create: `server/src/bots/strategies/seaBattleBot.ts`
- Create: `server/src/bots/strategies/minesweeperBot.ts`
- Create: `server/src/bots/index.ts`
- Modify: `server/src/__tests__/bot-strategies.test.ts`

**Interfaces:**
- Consumes: `BotStrategy` from `../types`; `SeaBattlePlayerView`, `MinesweeperView`, `GameType` from `../types`
- Produces:
  - `seaBattleBot: BotStrategy<SeaBattlePlayerView>`
  - `minesweeperBot: BotStrategy<MinesweeperView>`
  - `getBotStrategy(gameType: GameType): BotStrategy | undefined` in `server/src/bots/index.ts`

- [ ] **Step 1: Add failing tests for `seaBattleBot`, `minesweeperBot`, and `getBotStrategy` to `server/src/__tests__/bot-strategies.test.ts`**

Append to `server/src/__tests__/bot-strategies.test.ts`:

```ts
import { seaBattleBot } from '../bots/strategies/seaBattleBot';
import { minesweeperBot } from '../bots/strategies/minesweeperBot';
import { getBotStrategy } from '../bots';
import type { SeaBattlePlayerView, MinesweeperView } from '../types';

function emptyGrid(): string[][] {
  return Array.from({ length: 10 }, () => Array(10).fill(' '));
}

describe('seaBattleBot', () => {
  const baseView = (): SeaBattlePlayerView => ({
    player1Id: 'human-1',
    player2Id: 'bot:1',
    currentTurn: 'bot:1',
    phase: 'playing',
    winner: null,
    myGrid: emptyGrid(),
    enemyGrid: emptyGrid(),
    myShips: [{ type: 'Submarine', cells: [[0, 0]], hits: 0 }],
    enemySunkShips: 0,
    enemyShipsPlaced: 5,
  });

  it('auto-places ships during setup phase when fleet is empty', () => {
    const view = baseView();
    view.phase = 'setup';
    view.myShips = [];
    expect(seaBattleBot.decideAction(view, 'bot:1')).toEqual({ type: 'autoPlace' });

    view.myShips = [{ type: 'Submarine', cells: [[0, 0]], hits: 0 }];
    expect(seaBattleBot.decideAction(view, 'bot:1')).toBeNull();
  });

  it('extends an inline hit streak before firing orthogonally elsewhere', () => {
    const view = baseView();
    view.enemyGrid[4]![4] = 'H';
    view.enemyGrid[4]![5] = 'H';
    view.enemyGrid[4]![3] = 'M';
    const action = seaBattleBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'fire', payload: { row: 4, col: 6 } });
  });

  it('targets orthogonal neighbors of a single hit', () => {
    const view = baseView();
    view.enemyGrid[0]![0] = 'H';
    view.enemyGrid[0]![1] = 'M';
    const action = seaBattleBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'fire', payload: { row: 1, col: 0 } });
  });

  it('hunts on checkerboard parity on an empty enemy grid and never repeats shots', () => {
    const view = baseView();
    const action = seaBattleBot.decideAction(view, 'bot:1');
    expect(action?.type).toBe('fire');
    if (action?.type !== 'fire') return;
    expect((action.payload.row + action.payload.col) % 2).toBe(0);
  });
});

describe('minesweeperBot', () => {
  function makeCells(rows: number, cols: number): MinesweeperView['cells'] {
    return Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => ({ state: 'hidden' as const, adjacent: 0 })),
    );
  }

  const baseView = (rows = 4, cols = 4): MinesweeperView => ({
    difficulty: 'mudah',
    mode: 'santai',
    phase: 'playing',
    rows,
    cols,
    bombCount: 2,
    cells: makeCells(rows, cols),
    flagsUsed: 0,
    currentTurn: 1,
    playerOrder: ['human-1', 'bot:1'],
    chainActive: false,
    winner: null,
  });

  it('opens near the center on the first click of an unrevealed board', () => {
    const action = minesweeperBot.decideAction(baseView(8, 8), 'bot:1');
    expect(action).toEqual({ type: 'reveal', payload: { row: 4, col: 4 } });
  });

  it('reveals a guaranteed safe neighbor when flagged count matches adjacent number', () => {
    const view = baseView(2, 2);
    view.cells[0]![0] = { state: 'revealed', adjacent: 1 };
    view.cells[0]![1] = { state: 'flagged', adjacent: 0 };
    view.cells[1]![0] = { state: 'revealed', adjacent: 1 };
    // (1,1) is guaranteed safe
    const action = minesweeperBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'reveal', payload: { row: 1, col: 1 } });
  });

  it('flags a guaranteed bomb when hidden + flagged equals adjacent number', () => {
    const view = baseView(2, 2);
    view.cells[0]![0] = { state: 'revealed', adjacent: 1 };
    view.cells[0]![1] = { state: 'revealed', adjacent: 1 };
    view.cells[1]![0] = { state: 'revealed', adjacent: 1 };
    // only (1,1) is hidden -> must be bomb
    const action = minesweeperBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'toggleFlag', payload: { row: 1, col: 1 } });
  });

  it('passes during tantangan chainActive when no guaranteed safe move exists', () => {
    const view = baseView(2, 2);
    view.mode = 'tantangan';
    view.chainActive = true;
    view.cells[0]![0] = { state: 'revealed', adjacent: 1 };
    // (0,1), (1,0), (1,1) all hidden -> ambiguous, bot should pass instead of risking boom
    const action = minesweeperBot.decideAction(view, 'bot:1');
    expect(action).toEqual({ type: 'pass' });
  });
});

describe('getBotStrategy registry', () => {
  it('resolves a strategy for all 4 game types', () => {
    expect(getBotStrategy('snakes-ladders')).toBeDefined();
    expect(getBotStrategy('hangman')).toBeDefined();
    expect(getBotStrategy('sea-battle')).toBeDefined();
    expect(getBotStrategy('minesweeper')).toBeDefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/bot-strategies.test.ts`
Expected: FAIL (missing `seaBattleBot`, `minesweeperBot`, `bots/index.ts`).

- [ ] **Step 3: Create `server/src/bots/strategies/seaBattleBot.ts`**

```ts
import type { SeaBattlePlayerView } from '../../types';
import type { BotStrategy } from '../types';

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < 10 && c >= 0 && c < 10;
}

function pickRandom<T>(items: readonly T[]): T | null {
  if (items.length === 0) return null;
  return items[Math.floor(Math.random() * items.length)] ?? null;
}

export const seaBattleBot: BotStrategy<SeaBattlePlayerView> = {
  gameType: 'sea-battle',
  decideAction(view, botId) {
    if (!view || view.winner !== null) return null;

    if (view.phase === 'setup') {
      if (botId !== view.player1Id && botId !== view.player2Id) return null;
      return view.myShips.length === 0 ? { type: 'autoPlace' } : null;
    }

    if (view.phase !== 'playing' || view.currentTurn !== botId) return null;

    const grid = view.enemyGrid;
    const hits: [number, number][] = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        if (grid[r]?.[c] === 'H') hits.push([r, c]);
      }
    }

    // 1. Target Mode — Line Extension for >=2 adjacent inline hits
    const lineTargets: [number, number][] = [];
    const seenLine = new Set<string>();
    const addLineTarget = (r: number, c: number) => {
      if (!inBounds(r, c) || grid[r]?.[c] !== ' ') return;
      const key = `${r},${c}`;
      if (!seenLine.has(key)) {
        seenLine.add(key);
        lineTargets.push([r, c]);
      }
    };

    for (const [r, c] of hits) {
      if (inBounds(r, c + 1) && grid[r]?.[c + 1] === 'H') {
        addLineTarget(r, c - 1);
        let cc = c + 2;
        while (inBounds(r, cc) && grid[r]?.[cc] === 'H') cc++;
        addLineTarget(r, cc);
      }
      if (inBounds(r + 1, c) && grid[r + 1]?.[c] === 'H') {
        addLineTarget(r - 1, c);
        let rr = r + 2;
        while (inBounds(rr, c) && grid[rr]?.[c] === 'H') rr++;
        addLineTarget(rr, c);
      }
    }

    const linePick = pickRandom(lineTargets);
    if (linePick) {
      return { type: 'fire', payload: { row: linePick[0], col: linePick[1] } };
    }

    // 2. Target Mode — Orthogonal neighbors around any hit
    const orthoTargets: [number, number][] = [];
    const seenOrtho = new Set<string>();
    const dirs: readonly [number, number][] = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const [r, c] of hits) {
      for (const [dr, dc] of dirs) {
        const nr = r + dr;
        const nc = c + dc;
        const key = `${nr},${nc}`;
        if (inBounds(nr, nc) && grid[nr]?.[nc] === ' ' && !seenOrtho.has(key)) {
          seenOrtho.add(key);
          orthoTargets.push([nr, nc]);
        }
      }
    }

    const orthoPick = pickRandom(orthoTargets);
    if (orthoPick) {
      return { type: 'fire', payload: { row: orthoPick[0], col: orthoPick[1] } };
    }

    // 3. Hunt Mode — Checkerboard parity first, then remaining empty cells
    const parityCells: [number, number][] = [];
    const otherCells: [number, number][] = [];
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        if (grid[r]?.[c] === ' ') {
          if ((r + c) % 2 === 0) parityCells.push([r, c]);
          else otherCells.push([r, c]);
        }
      }
    }

    const huntPick = pickRandom(parityCells) ?? pickRandom(otherCells);
    if (!huntPick) return null;
    return { type: 'fire', payload: { row: huntPick[0], col: huntPick[1] } };
  },
};
```

- [ ] **Step 4: Create `server/src/bots/strategies/minesweeperBot.ts`**

```ts
import type { MinesweeperView } from '../../types';
import type { BotStrategy } from '../types';

function neighbors(rows: number, cols: number, r: number, c: number): [number, number][] {
  const out: [number, number][] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out.push([nr, nc]);
    }
  }
  return out;
}

export const minesweeperBot: BotStrategy<MinesweeperView> = {
  gameType: 'minesweeper',
  decideAction(view, botId) {
    if (!view || view.phase !== 'playing' || view.winner !== null) return null;
    if (view.playerOrder[view.currentTurn] !== botId) return null;
    if (view.cells.length === 0) return null;

    const { rows, cols, cells } = view;
    let hasRevealed = false;
    const allHidden: [number, number][] = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = cells[r]?.[c];
        if (!cell) continue;
        if (cell.state === 'revealed') hasRevealed = true;
        else if (cell.state === 'hidden') allHidden.push([r, c]);
      }
    }

    if (allHidden.length === 0) return null;

    // First click on an unrevealed board: open near center (3x3 safe zone).
    if (!hasRevealed) {
      const centerRow = Math.floor(rows / 2);
      const centerCol = Math.floor(cols / 2);
      if (cells[centerRow]?.[centerCol]?.state === 'hidden') {
        return { type: 'reveal', payload: { row: centerRow, col: centerCol } };
      }
      const [r, c] = allHidden[0]!;
      return { type: 'reveal', payload: { row: r, col: c } };
    }

    // Single-cell constraint solver + per-hidden-cell risk map
    const safeReveals: [number, number][] = [];
    const safeKeys = new Set<string>();
    const bombFlags: [number, number][] = [];
    const bombKeys = new Set<string>();
    const riskByKey = new Map<string, number>();

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = cells[r]?.[c];
        if (!cell || cell.state !== 'revealed' || cell.adjacent <= 0) continue;

        const hiddenN: [number, number][] = [];
        let flaggedCount = 0;
        for (const [nr, nc] of neighbors(rows, cols, r, c)) {
          const nb = cells[nr]?.[nc];
          if (!nb) continue;
          if (nb.state === 'flagged') flaggedCount++;
          else if (nb.state === 'hidden') hiddenN.push([nr, nc]);
        }

        if (hiddenN.length === 0) continue;

        if (flaggedCount === cell.adjacent) {
          for (const [nr, nc] of hiddenN) {
            const key = `${nr},${nc}`;
            if (!safeKeys.has(key)) {
              safeKeys.add(key);
              safeReveals.push([nr, nc]);
            }
          }
        } else if (flaggedCount + hiddenN.length === cell.adjacent) {
          for (const [nr, nc] of hiddenN) {
            const key = `${nr},${nc}`;
            if (!bombKeys.has(key)) {
              bombKeys.add(key);
              bombFlags.push([nr, nc]);
            }
          }
        } else {
          const remainingBombs = Math.max(0, cell.adjacent - flaggedCount);
          const localRisk = remainingBombs / hiddenN.length;
          for (const [nr, nc] of hiddenN) {
            const key = `${nr},${nc}`;
            const prev = riskByKey.get(key) ?? 0;
            if (localRisk > prev) riskByKey.set(key, localRisk);
          }
        }
      }
    }

    // 1. Guaranteed safe reveal
    if (safeReveals.length > 0) {
      const [row, col] = safeReveals[0]!;
      return { type: 'reveal', payload: { row, col } };
    }

    // 2. In tantangan chainActive, pass safely instead of guessing
    if (view.mode === 'tantangan' && view.chainActive) {
      return { type: 'pass' };
    }

    // 3. Guaranteed bomb flag
    if (bombFlags.length > 0) {
      const [row, col] = bombFlags[0]!;
      return { type: 'toggleFlag', payload: { row, col } };
    }

    // 4. Fallback: reveal hidden cell with lowest estimated risk
    const remainingBombsGlobal = Math.max(0, view.bombCount - view.flagsUsed);
    const baseRisk = remainingBombsGlobal / Math.max(1, allHidden.length);
    let bestCell = allHidden[0]!;
    let bestRisk = Infinity;
    for (const [r, c] of allHidden) {
      const risk = riskByKey.get(`${r},${c}`) ?? baseRisk;
      if (risk < bestRisk) {
        bestRisk = risk;
        bestCell = [r, c];
      }
    }
    return { type: 'reveal', payload: { row: bestCell[0], col: bestCell[1] } };
  },
};
```

- [ ] **Step 5: Create `server/src/bots/index.ts`**

```ts
import type { GameType } from '../types';
import type { BotStrategy } from './types';
import { snakesLaddersBot } from './strategies/snakesLaddersBot';
import { seaBattleBot } from './strategies/seaBattleBot';
import { minesweeperBot } from './strategies/minesweeperBot';
import { hangmanBot } from './strategies/hangmanBot';

const STRATEGIES: Record<GameType, BotStrategy<never>> = {
  'snakes-ladders': snakesLaddersBot,
  'sea-battle': seaBattleBot,
  'minesweeper': minesweeperBot,
  'hangman': hangmanBot,
};

export function getBotStrategy(gameType: GameType): BotStrategy | undefined {
  return STRATEGIES[gameType] as BotStrategy | undefined;
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd server ; npx vitest run src/__tests__/bot-strategies.test.ts`
Expected: PASS (all strategy tests green).

- [ ] **Step 7: Commit**

```powershell
git add server/src/bots/strategies/seaBattleBot.ts server/src/bots/strategies/minesweeperBot.ts server/src/bots/index.ts server/src/__tests__/bot-strategies.test.ts
git commit -m "feat(bots): add fair Sea Battle & Minesweeper strategies and strategy registry"
```

---

### Task 4: `BotRunner` Scheduler, Broadcast Optimization & Server Wiring

**Files:**
- Create: `server/src/bots/botRunner.ts`
- Modify: `server/src/broadcaster.ts`
- Modify: `server/src/gameService.ts`
- Modify: `server/src/socketHandlers.ts`
- Create: `server/src/__tests__/bot-runner.test.ts`

**Interfaces:**
- Consumes: `getBotStrategy` (`server/src/bots`), `BotRunnerDeps` / `BotDelayProvider` (`server/src/bots/types`), `addBotToRoom` / `removeBotFromRoom` / `getRoom` (`server/src/rooms`), `dispatchEngineEvents` (`server/src/broadcaster`)
- Produces:
  - `setBotDelayProvider(fn: BotDelayProvider): void` & `resetBotDelayProvider(): void`
  - `findActionableBotId(instance: GameInstance, room: Room): { botId: string; delayPhase: BotDelayPhase } | null`
  - `scheduleBotTurnIfNeeded(io: IOServer, roomId: string, deps: BotRunnerDeps): void`
  - `cancelBotTurn(roomId: string): void` & `cancelAllBotTurns(): void`
  - `triggerBotTurn(io: IOServer, roomId: string): void` exported from `server/src/gameService.ts`

- [ ] **Step 1: Write the failing integration test `server/src/__tests__/bot-runner.test.ts`**

```ts
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom, getRoom } from '../rooms';
import { GAMES } from '../gameService';
import { setBotDelayProvider, resetBotDelayProvider, cancelAllBotTurns } from '../bots/botRunner';
import type { Room, RoomAck, SeaBattlePlayerView, SnakesLaddersState, MinesweeperView, HangmanView } from '../../../shared/types';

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
    await waitForConnect(host);
    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Solo Test',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    expect(created.ok).toBe(true);
    const room = created.room!;
    createdRoomIds.push(room.id);

    const addRes = await emitAck<{ ok: boolean; error?: string }>(host, 'bot:add');
    expect(addRes.ok).toBe(true);
    const liveRoom = getRoom(room.id)!;
    expect(liveRoom.players).toHaveLength(2);
    const bot = liveRoom.players.find((p) => p.isBot)!;
    expect(bot).toBeDefined();

    const rmRes = await emitAck<{ ok: boolean; error?: string }>(host, 'bot:remove', { botId: bot.id });
    expect(rmRes.ok).toBe(true);
    expect(getRoom(room.id)!.players).toHaveLength(1);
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
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/bot-runner.test.ts`
Expected: FAIL (`botRunner` module does not exist).

- [ ] **Step 3: Create `server/src/bots/botRunner.ts`**

```ts
import { getRoom } from '../rooms';
import { dispatchEngineEvents, type IOServer } from '../broadcaster';
import type { GameInstance } from '../games/base';
import type { Room, SeaBattleState } from '../types';
import { getBotStrategy } from './index';
import type { BotDelayPhase, BotDelayProvider, BotRunnerDeps } from './types';

const BOT_TIMERS = new Map<string, NodeJS.Timeout>();

const defaultDelayProvider: BotDelayProvider = (phase) => {
  if (phase === 'setup') return 600 + Math.floor(Math.random() * 300);
  return 800 + Math.floor(Math.random() * 600);
};

let delayProvider: BotDelayProvider = defaultDelayProvider;

export function setBotDelayProvider(fn: BotDelayProvider): void {
  delayProvider = fn;
}

export function resetBotDelayProvider(): void {
  delayProvider = defaultDelayProvider;
}

export function cancelBotTurn(roomId: string): void {
  const timer = BOT_TIMERS.get(roomId);
  if (timer) {
    clearTimeout(timer);
    BOT_TIMERS.delete(roomId);
  }
}

export function cancelAllBotTurns(): void {
  for (const timer of BOT_TIMERS.values()) {
    clearTimeout(timer);
  }
  BOT_TIMERS.clear();
}

export function findActionableBotId(
  instance: GameInstance,
  room: Room,
  computeNextTurnId: (inst: GameInstance) => string | null,
): { botId: string; delayPhase: BotDelayPhase } | null {
  const s = instance.state as { winner?: unknown; phase?: string };
  if (s?.winner != null) return null;

  // Pause bots while zero connected humans are present (e.g. sole human in 60s reconnect grace).
  const hasConnectedHuman = room.players.some((p) => !p.isBot && !p.disconnected);
  if (!hasConnectedHuman) return null;

  if (instance.gameType === 'sea-battle' && s.phase === 'setup') {
    const sb = instance.state as SeaBattleState;
    const p1 = room.players.find((p) => p.id === sb.player1Id);
    if (p1?.isBot && sb.ships1.length === 0) {
      return { botId: sb.player1Id, delayPhase: 'setup' };
    }
    const p2 = room.players.find((p) => p.id === sb.player2Id);
    if (p2?.isBot && sb.ships2.length === 0) {
      return { botId: sb.player2Id, delayPhase: 'setup' };
    }
    return null;
  }

  if ((instance.gameType === 'hangman' || instance.gameType === 'minesweeper') && s.phase === 'config') {
    return null;
  }

  const currentId = computeNextTurnId(instance);
  if (!currentId) return null;
  const currentPlayer = room.players.find((p) => p.id === currentId);
  if (!currentPlayer?.isBot) return null;
  return { botId: currentId, delayPhase: 'turn' };
}

export function scheduleBotTurnIfNeeded(io: IOServer, roomId: string, deps: BotRunnerDeps): void {
  if (BOT_TIMERS.has(roomId)) return;

  const room = getRoom(roomId);
  const instance = deps.games.get(roomId);
  if (!room || !instance || room.state !== 'playing') return;

  const target = findActionableBotId(instance, room, deps.computeNextTurnId);
  if (!target) return;

  const delay = Math.max(0, delayProvider(target.delayPhase));
  const timer = setTimeout(() => {
    BOT_TIMERS.delete(roomId);
    executeBotStep(io, roomId, deps);
  }, delay);
  timer.unref();
  BOT_TIMERS.set(roomId, timer);
}

function executeBotStep(io: IOServer, roomId: string, deps: BotRunnerDeps): void {
  const room = getRoom(roomId);
  const instance = deps.games.get(roomId);
  if (!room || !instance || room.state !== 'playing') return;

  const target = findActionableBotId(instance, room, deps.computeNextTurnId);
  if (!target) return;

  const engine = deps.engines[instance.gameType];
  const strategy = getBotStrategy(instance.gameType);
  if (!engine || !strategy) return;

  let action = null;
  try {
    const projected = deps.stateForClient(instance.gameType, instance.state, target.botId);
    action = strategy.decideAction(projected, target.botId);
  } catch (err) {
    console.error(`[Bot:${instance.gameType}] decideAction error:`, err);
  }

  const runAction = (act: { type: string; payload?: unknown }) => {
    const res = engine.handleAction(instance.state, target.botId, act);
    instance.state = res.newState;
    return res;
  };

  let result: ReturnType<typeof engine.handleAction> | null = null;
  if (action) {
    try {
      result = runAction(action);
    } catch (err) {
      console.error(`[Bot:${instance.gameType}] handleAction error:`, err);
    }
  }

  const failed = !result || result.events.every((e) => e.type === 'error');
  if (failed) {
    const phase = (instance.state as { phase?: string }).phase;
    const canPassFallback =
      (instance.gameType === 'minesweeper' || instance.gameType === 'sea-battle') &&
      phase === 'playing';
    if (canPassFallback) {
      try {
        result = runAction({ type: 'pass' });
      } catch (err) {
        console.error(`[Bot:${instance.gameType}] fallback pass error:`, err);
        return;
      }
    } else {
      console.error(`[Bot:${instance.gameType}] bot produced no valid action for ${target.botId}`);
      return;
    }
  }

  if (!result || result.events.every((e) => e.type === 'error')) return;

  instance.lastActionAt = Date.now();
  try {
    dispatchEngineEvents(io, instance, result.events, {
      projectState: deps.stateForClient,
      games: deps.games,
      onAfterGameOver: (id) => {
        cancelBotTurn(id);
        deps.evictDisconnectedPlayers(io, id);
      },
      getTimerMeta: (inst) => deps.getTurnTimerMeta(inst),
    });
  } catch (err) {
    console.error(`[Bot:${instance.gameType}] dispatch error:`, err);
    return;
  }

  // Schedule next step if another bot (or same bot in Minesweeper tantangan chain / Sea Battle setup) needs to act.
  scheduleBotTurnIfNeeded(io, roomId, deps);
}
```

- [ ] **Step 4: Wire `broadcaster.ts`, `gameService.ts`, and `socketHandlers.ts`**

1. In `server/src/broadcaster.ts`:
   - In `broadcastPerPlayerState`, skip bots:
     ```ts
     for (const player of room.players) {
       if (player.isBot) continue;
       const projection = projectState(instance.gameType, instance.state, player.id);
       io.to(player.id).emit('game:state', projection);
     }
     ```
2. In `server/src/gameService.ts`:
   - Import `cancelBotTurn`, `cancelAllBotTurns`, `scheduleBotTurnIfNeeded` from `./bots/botRunner`.
   - Export `triggerBotTurn(io: IO, roomId: string): void` calling `scheduleBotTurnIfNeeded(io, roomId, { games: GAMES, engines, stateForClient, computeNextTurnId, getTurnTimerMeta, evictDisconnectedPlayers })`.
   - Add `'bot'` to `RATE_PREFIXES`.
   - Call `cancelBotTurn(result.roomId)` whenever `processPlayerExit` deletes `GAMES` (room deleted or finished reset), and inside `onAfterGameOver` callbacks.
   - Call `cancelBotTurn(room.id)` in `sweepRooms` when deleting a stale room, and `cancelAllBotTurns()` inside `stopAllSweepers()`.
   - Call `triggerBotTurn(io, roomId)` at the end of `finishImmediateMidGameExit` (when `!outcome.gameOver`) and at the end of `processTimeouts` (after `dispatchEngineEvents`).
3. In `server/src/socketHandlers.ts`:
   - Import `addBotToRoom`, `removeBotFromRoom` from `./rooms`, `triggerBotTurn` from `./gameService`, `cancelBotTurn` from `./bots/botRunner`.
   - Register `'bot:add'` and `'bot:remove'` inside `registerSocketHandlers(io)`:
     ```ts
     socket.on('bot:add', safeHandler('bot:add', socket, (callback?: (ack: { ok: boolean; error?: string }) => void) => {
       const reply = (ack: { ok: boolean; error?: string }) => {
         if (typeof callback === 'function') callback(ack);
         else if (!ack.ok && ack.error) socket.emit('room:error', { message: ack.error });
       };
       if (!allowEvent(`bot:${socket.id}`, 20, 10_000)) {
         reply({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
         return;
       }
       const res = addBotToRoom(socket.id);
       if (!res.ok) {
         reply({ ok: false, error: res.error });
         return;
       }
       io.to(res.room.id).emit('player:update', res.room.players);
       reply({ ok: true });
     }));

     socket.on('bot:remove', safeHandler('bot:remove', socket, (data, callback?: (ack: { ok: boolean; error?: string }) => void) => {
       const reply = (ack: { ok: boolean; error?: string }) => {
         if (typeof callback === 'function') callback(ack);
         else if (!ack.ok && ack.error) socket.emit('room:error', { message: ack.error });
       };
       if (!allowEvent(`bot:${socket.id}`, 20, 10_000)) {
         reply({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
         return;
       }
       if (!data || typeof data !== 'object' || typeof data.botId !== 'string') {
         reply({ ok: false, error: 'ID bot tidak valid' });
         return;
       }
       const res = removeBotFromRoom(socket.id, data.botId);
       if (!res.ok) {
         reply({ ok: false, error: res.error });
         return;
       }
       io.to(res.room.id).emit('player:update', res.room.players);
       reply({ ok: true });
     }));
     ```
   - In `game:action` `onAfterGameOver`, call `cancelBotTurn(id)` before `evictDisconnectedPlayers(io, id)`, and after `dispatchEngineEvents` call `triggerBotTurn(io, instance.roomId)`.
   - In `launchGame`, call `cancelBotTurn(roomData.id)` before setting up the new instance and call `triggerBotTurn(io, roomData.id)` at the end.
   - In `restoreMidGameSeat`, call `triggerBotTurn(io, room.id)` after broadcasting `player:update` / `turn` so a solo game paused during human refresh resumes smoothly.

- [ ] **Step 5: Run full server tests & typecheck**

Run: `cd server ; npx tsc --noEmit ; npm test`
Expected: PASS (all existing 103 tests + all new bot tests green).

- [ ] **Step 6: Commit**

```powershell
git add server/src/bots/botRunner.ts server/src/broadcaster.ts server/src/gameService.ts server/src/socketHandlers.ts server/src/__tests__/bot-runner.test.ts
git commit -m "feat(bots): implement BotRunner scheduler and Socket.IO bot integration"
```

---

### Task 5: Frontend Bot Helpers & `useRoom` Actions

**Files:**
- Create: `frontend/src/lib/botUtils.ts`
- Modify: `frontend/src/hooks/useRoom.ts`
- Create: `frontend/src/__tests__/bot-ui.test.ts`

**Interfaces:**
- Consumes: `Player`, `Room`, `GameType` from `@/types`; `'bot:add'` / `'bot:remove'` socket events
- Produces:
  - `getMaxPlayersForGame(gameType: GameType | null): number`
  - `canAddBot(players: readonly Player[], gameType: GameType | null, isHost: boolean, roomState: Room['state']): boolean`
  - `addBot: () => void` and `removeBot: (botId: string) => void` on `useRoom`

- [ ] **Step 1: Write the failing test `frontend/src/__tests__/bot-ui.test.ts`**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getMaxPlayersForGame, canAddBot } from '../lib/botUtils';
import type { Player } from '../types';

const makePlayer = (id: string, isBot = false): Player => ({
  id,
  nickname: isBot ? `Bot ${id}` : `User ${id}`,
  color: '#FF6B6B',
  emoji: isBot ? '🤖' : '🦊',
  isHost: !isBot && id === 'p1',
  isReady: isBot,
  joinedAt: 0,
  isBot,
});

describe('getMaxPlayersForGame', () => {
  it('returns 2 for sea-battle and 4 for other games or null', () => {
    assert.equal(getMaxPlayersForGame('sea-battle'), 2);
    assert.equal(getMaxPlayersForGame('snakes-ladders'), 4);
    assert.equal(getMaxPlayersForGame('hangman'), 4);
    assert.equal(getMaxPlayersForGame('minesweeper'), 4);
    assert.equal(getMaxPlayersForGame(null), 4);
  });
});

describe('canAddBot', () => {
  it('allows host in waiting room when below max players', () => {
    const one = [makePlayer('p1')];
    assert.equal(canAddBot(one, 'sea-battle', true, 'waiting'), true);
    assert.equal(canAddBot(one, 'snakes-ladders', true, 'waiting'), true);
  });

  it('disallows non-host, non-waiting rooms, or full rooms', () => {
    const one = [makePlayer('p1')];
    const two = [makePlayer('p1'), makePlayer('b1', true)];
    const four = [makePlayer('p1'), makePlayer('b1', true), makePlayer('b2', true), makePlayer('b3', true)];

    assert.equal(canAddBot(one, 'snakes-ladders', false, 'waiting'), false);
    assert.equal(canAddBot(one, 'snakes-ladders', true, 'playing'), false);
    assert.equal(canAddBot(one, 'snakes-ladders', true, 'finished'), false);
    assert.equal(canAddBot(two, 'sea-battle', true, 'waiting'), false);
    assert.equal(canAddBot(two, 'snakes-ladders', true, 'waiting'), true);
    assert.equal(canAddBot(four, 'snakes-ladders', true, 'waiting'), false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend ; ..\server\node_modules\.bin\tsx --test src/__tests__/bot-ui.test.ts`
Expected: FAIL (`../lib/botUtils` not found).

- [ ] **Step 3: Create `frontend/src/lib/botUtils.ts`**

```ts
import type { GameType, Player, Room } from '@/types';

export function getMaxPlayersForGame(gameType: GameType | null): number {
  return gameType === 'sea-battle' ? 2 : 4;
}

export function canAddBot(
  players: readonly Player[],
  gameType: GameType | null,
  isHost: boolean,
  roomState: Room['state'],
): boolean {
  if (!isHost || roomState !== 'waiting') return false;
  return players.length < getMaxPlayersForGame(gameType);
}
```

- [ ] **Step 4: Add `addBot` and `removeBot` to `frontend/src/hooks/useRoom.ts`**

Add `addBot: () => void;` and `removeBot: (botId: string) => void;` to `UseRoomReturn`, implement callbacks using `socket.timeout(10_000).emit('bot:add', ...)` and `socket.timeout(10_000).emit('bot:remove', { botId }, ...)` (writing `res.error` into `setRoomStoreState({ error })` on failure), and return both from `useRoom`.

- [ ] **Step 5: Run frontend unit tests & typecheck**

Run: `cd frontend ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts ; npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add frontend/src/lib/botUtils.ts frontend/src/hooks/useRoom.ts frontend/src/__tests__/bot-ui.test.ts
git commit -m "feat(frontend): add bot slot helpers and useRoom bot actions"
```

---

### Task 6: Frontend Lobby Bot Controls (`PlayerCard`, `PlayerList`, `RoomPage`) & Full Verification

**Files:**
- Modify: `frontend/src/components/room/PlayerCard.tsx`
- Modify: `frontend/src/components/room/PlayerList.tsx`
- Modify: `frontend/src/app/room/[pin]/page.tsx`

**Interfaces:**
- Consumes: `getMaxPlayersForGame`, `canAddBot` from `@/lib/botUtils`; `addBot`, `removeBot` from `useRoom`
- Produces: Complete Lobby UI for adding/removing bots with `BOT` badge and dynamic slot counter

- [ ] **Step 1: Update `frontend/src/components/room/PlayerCard.tsx`**

Extend `PlayerCardProps`:
```ts
interface PlayerCardProps {
  player: Player;
  isMe: boolean;
  canRemove?: boolean;
  onRemove?: () => void;
}
```
Render a compact `BOT` pill badge next to `player.nickname` when `player.isBot` is true (`bg-indigo-100 text-indigo-700 text-[10px] font-extrabold px-1.5 py-0.5 rounded-full ml-1.5 align-middle`), and render an accessible remove button when `canRemove && player.isBot && onRemove`:
```tsx
{canRemove && player.isBot && onRemove && (
  <button
    type="button"
    onClick={onRemove}
    aria-label={`Hapus ${player.nickname}`}
    title="Hapus Bot"
    className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-gray-400 hover:text-red-500 hover:bg-red-50 transition-colors"
  >
    ✕
  </button>
)}
```

- [ ] **Step 2: Update `frontend/src/components/room/PlayerList.tsx`**

Extend `PlayerListProps`:
```ts
interface PlayerListProps {
  players: Player[];
  myId: string | undefined;
  maxPlayers?: number;
  canManageBots?: boolean;
  canAddBot?: boolean;
  onAddBot?: () => void;
  onRemoveBot?: (botId: string) => void;
}
```
Display header row with `Pemain ({players.length}/{maxPlayers})` on the left and a compact `🤖 + Tambah Bot` button on the right when `canManageBots && onAddBot` (disabled when `!canAddBot`), and pass `canRemove={Boolean(canManageBots && p.isBot)}` and `onRemove={onRemoveBot ? () => onRemoveBot(p.id) : undefined}` to each `PlayerCard`.

- [ ] **Step 3: Wire `frontend/src/app/room/[pin]/page.tsx`**

Destructure `addBot, removeBot` from `useRoom(socket)`, import `getMaxPlayersForGame, canAddBot` from `@/lib/botUtils`, and update `<PlayerList>`:
```tsx
<PlayerList
  players={players}
  myId={myId}
  maxPlayers={getMaxPlayersForGame(room.gameType)}
  canManageBots={isHost && room.state === 'waiting'}
  canAddBot={canAddBot(players, room.gameType, isHost, room.state)}
  onAddBot={addBot}
  onRemoveBot={removeBot}
/>
```

- [ ] **Step 4: Run full cross-package verification**

Run server checks:
```powershell
cd server ; npx tsc --noEmit ; npm run build ; npm test
```
Run frontend checks:
```powershell
cd frontend ; npx tsc --noEmit ; npm run lint ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts ; npm run build
```
Expected: All typechecks, lint, unit/integration tests, and production builds exit 0 with zero errors.

- [ ] **Step 5: Commit**

```powershell
git add frontend/src/components/room/PlayerCard.tsx frontend/src/components/room/PlayerList.tsx "frontend/src/app/room/[pin]/page.tsx"
git commit -m "feat(lobby): add bot badges and host add/remove bot controls"
```
