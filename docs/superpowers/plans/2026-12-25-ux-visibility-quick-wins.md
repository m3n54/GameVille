# Paket 1: UX & Visibilitas Quick Wins Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the 4 Paket 1 UX & visibility upgrades (90s relative turn countdown + `turnTimeout` toast, non-host config waiting screens for Hangman/Minesweeper, real player emoji+nickname+reconnect indicators across all 4 games, and copy PIN/Link buttons with visual feedback and HTTP/LAN fallback).

**Architecture:** Server derives turn timer metadata from a single source of truth (`isTurnTimeoutActive` + `getTurnTimerMeta` in `gameService.ts`) and piggybacks `{ turnRemainingMs, turnDurationMs }` onto existing `SyncAck` and `game:action` (`turn`, `revealResult`) broadcasts via `broadcaster.ts` with zero new Socket.IO events. Frontend renders one shared `TurnStatusBar` (backed by `useTurnStatus` + `turnUtils.ts`) above the active game in `RoomPage`, passes `players` and `isHost` down to all 4 game containers for real player labels and non-host config waiting screens, and extracts `CopyRoomActions` + `clipboard.ts` for lobby copy UX.

**Tech Stack:** TypeScript 5 (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`), Express + Socket.IO 4, Next.js 14 App Router, React 18, Tailwind CSS, Framer Motion, Vitest (server), Node `node:test` via `tsx --test` (frontend).

**Spec:** `docs/superpowers/specs/2026-12-25-ux-visibility-quick-wins-design.md`

## Global Constraints

- TypeScript `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true` in both `server/` and `frontend/`.
- Tailwind CSS only; palette tokens: `primary #FF9BB5`, `secondary #A8D8EA`, `accent #FFD3B6`, `success #B5EAD7`, `warning #FFDAC1`, `cute.bg #FFF5F7`, `cute.surface #FFFFFF`, `cute.text #4A4A4A`, `cute.muted #9CA3AF`.
- Indonesian (`id`) user-facing copy.
- Never call `disconnectSocket()` on unmount; always remove listeners with `socket.off(event, namedHandler)`.
- Zero new npm packages; server tests run via `npm test` (Vitest), frontend unit tests run via `..\server\node_modules\.bin\tsx --test`.
- All 98 existing server tests and 7 existing frontend tests must stay green.

---

## File Structure

| File | Action | Responsibility |
| :--- | :--- | :--- |
| `shared/types.ts` | Modify | Export `TurnTimerMeta`; add `turnRemainingMs?: number \| null` and `turnDurationMs?: number` to `SyncAck`. |
| `server/src/types.ts` | Modify | Re-export `TurnTimerMeta`. |
| `server/src/gameService.ts` | Modify | Add `isTurnTimeoutActive`, `getTurnTimerMeta`; reuse in `processTimeouts` and `finishImmediateMidGameExit`. |
| `server/src/broadcaster.ts` | Modify | Accept optional `getTimerMeta` in `dispatchEngineEvents`; attach timer metadata to `turn`, `gameStart` follow-up `turn`, and `revealResult`. |
| `server/src/socketHandlers.ts` | Modify | Pass `getTurnTimerMeta` into `dispatchEngineEvents`, `launchGame`, and `room:sync` `SyncAck`. |
| `server/src/__tests__/timeout.test.ts` | Modify | Unit & integration tests for `isTurnTimeoutActive`, `getTurnTimerMeta`, `room:sync` timer fields, `launchGame`, and Minesweeper `tantangan` chain timer reset. |
| `frontend/src/types/index.ts` | Modify | Re-export `TurnTimerMeta`. |
| `frontend/src/lib/turnUtils.ts` | Create | Pure helpers: `resolveTurnPlayerId`, `getCountdownDisplay`, `formatPlayerLabel`, `formatTimeoutMessage`. |
| `frontend/src/lib/clipboard.ts` | Create | `copyTextToClipboard(text)` with Clipboard API + hidden-textarea `execCommand('copy')` fallback. |
| `frontend/src/__tests__/ux-visibility.test.ts` | Create | Frontend unit tests for `turnUtils.ts` and `clipboard.ts`. |
| `frontend/src/hooks/useTurnStatus.ts` | Create | Subscribes to `game:action` (`turn`, `revealResult`, `turnTimeout`), runs 250ms relative countdown, pauses on `disconnected`, manages 4s `timeoutToast`. |
| `frontend/src/components/room/TurnStatusBar.tsx` | Create | Shared turn banner + urgency-colored countdown progress bar + disconnect pause + `turnTimeout` toast. |
| `frontend/src/components/room/CopyRoomActions.tsx` | Create | Lobby clickable PIN badge & `"📋 Salin Link"` pill button with 2s `"✅ Tersalin!"` state. |
| `frontend/src/hooks/useRoom.ts` | Modify | Forward `SyncAck` timer metadata (`turnPlayerId`, `turnRemainingMs`, `turnDurationMs`) through `syncRoom`. |
| `frontend/src/app/room/[pin]/page.tsx` | Modify | Mount `TurnStatusBar` and `CopyRoomActions`, wire `syncTurnMeta` (reset on rematch/leave), pass `players` and `isHost` to all 4 game containers. |
| `frontend/src/components/games/hangman/HangmanContainer.tsx` | Modify | Add `players`/`isHost` props; non-host config waiting card; real player label on turn status. |
| `frontend/src/components/games/minesweeper/MinesweeperContainer.tsx` | Modify | Add `players`/`isHost` props; non-host config waiting card; replace `"Giliran lawan"` with real teammate emoji+nickname. |
| `frontend/src/components/games/snakes-ladders/SnakesLaddersContainer.tsx` | Modify | Add `players` prop; render real emoji+nickname+reconnect badge on scoreboard and turn message. |
| `frontend/src/components/games/sea-battle/SeaBattleContainer.tsx` | Modify | Add `players` prop; render real opponent emoji+nickname+reconnect badge on enemy grid header and messages. |

---

### Task 1: Shared Contract & Server Turn Timer Metadata

**Files:**
- Modify: `shared/types.ts:36-46`
- Modify: `server/src/types.ts:1-8`
- Modify: `server/src/gameService.ts:165-185,260-340`
- Modify: `server/src/broadcaster.ts:55-115`
- Modify: `server/src/socketHandlers.ts:245-260,390-415,535-565`
- Test: `server/src/__tests__/timeout.test.ts`

**Interfaces:**
- Consumes: `TURN_TIMEOUT_MS`, `GameInstance`, `GAMES`, `dispatchEngineEvents`
- Produces:
  - `shared/types.ts`: `export interface TurnTimerMeta { turnRemainingMs: number; turnDurationMs: number; }` and `SyncAck` with `turnRemainingMs?: number | null; turnDurationMs?: number;`
  - `server/src/gameService.ts`: `export function isTurnTimeoutActive(instance: GameInstance): boolean` and `export function getTurnTimerMeta(instance: GameInstance, now?: number): TurnTimerMeta | null`
  - `server/src/broadcaster.ts`: `dispatchEngineEvents` accepts optional `getTimerMeta?: (instance: GameInstance) => TurnTimerMeta | null`

- [ ] **Step 1: Write the failing server tests in `server/src/__tests__/timeout.test.ts`**

Add the import update at top of `server/src/__tests__/timeout.test.ts` and a new `describe('TurnTimerMeta & SyncAck visibility (Paket 1)')` block at the bottom:

```ts
// Top import in server/src/__tests__/timeout.test.ts:
import {
  GAMES,
  processTimeouts,
  TURN_TIMEOUT_MS,
  isTurnTimeoutActive,
  getTurnTimerMeta,
} from '../gameService';
import type { Room, SyncAck } from '../../../shared/types';
```

```ts
describe('TurnTimerMeta & SyncAck visibility (Paket 1)', () => {
  it('getTurnTimerMeta returns active remaining ms only for timed playing matches', async () => {
    const { host, roomId } = await startMatch('minesweeper', 'tantangan');
    const instance = GAMES.get(roomId)!;

    expect(isTurnTimeoutActive(instance)).toBe(true);
    const now = instance.lastActionAt + 15_000;
    expect(getTurnTimerMeta(instance, now)).toEqual({
      turnDurationMs: TURN_TIMEOUT_MS,
      turnRemainingMs: TURN_TIMEOUT_MS - 15_000,
    });

    // Config phase must NOT report an active timer.
    (instance.state as { phase: string }).phase = 'config';
    expect(isTurnTimeoutActive(instance)).toBe(false);
    expect(getTurnTimerMeta(instance, now)).toBeNull();

    // Finished match must NOT report an active timer.
    (instance.state as { phase: string; winner: string | null }).phase = 'playing';
    (instance.state as { winner: string | null }).winner = 'team';
    expect(isTurnTimeoutActive(instance)).toBe(false);
    expect(getTurnTimerMeta(instance, now)).toBeNull();
    void host;
  }, 15_000);

  it('room:sync returns turnRemainingMs and turnDurationMs for active snakes-ladders match', async () => {
    const { host, roomId } = await startMatch('snakes-ladders');
    const room = getRoom(roomId)!;
    const instance = GAMES.get(roomId)!;
    instance.lastActionAt = Date.now() - 20_000;

    const sync = await onceAck<SyncAck>(host, 'room:sync', { pin: room.pin });
    expect(sync.ok).toBe(true);
    expect(sync.turnDurationMs).toBe(TURN_TIMEOUT_MS);
    expect(typeof sync.turnRemainingMs).toBe('number');
    expect(sync.turnRemainingMs!).toBeLessThanOrEqual(TURN_TIMEOUT_MS - 19_000);
    expect(sync.turnRemainingMs!).toBeGreaterThan(0);
  }, 15_000);

  it('minesweeper tantangan safe reveal attaches fresh turnRemainingMs on revealResult', async () => {
    const { host } = await startMatch('minesweeper', 'tantangan');
    const revealEvt = waitForGameAction(host, 'revealResult');
    host.emit('game:action', { type: 'reveal', payload: { row: 0, col: 0 } });
    const evt = await revealEvt;

    expect(evt.turnDurationMs).toBe(TURN_TIMEOUT_MS);
    expect(typeof evt.turnRemainingMs).toBe('number');
    expect(evt.turnRemainingMs).toBeGreaterThan(TURN_TIMEOUT_MS - 5_000);
  }, 15_000);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server && npm test -- timeout`
Expected: FAIL (`isTurnTimeoutActive` / `getTurnTimerMeta` not exported, `sync.turnDurationMs` undefined).

- [ ] **Step 3: Update `shared/types.ts` and `server/src/types.ts`**

In `shared/types.ts`:
```ts
export interface TurnTimerMeta {
  turnRemainingMs: number;
  turnDurationMs: number;
}

export interface SyncAck {
  ok: boolean;
  room?: Room;
  error?: string;
  gameState?: unknown;
  turnPlayerId?: string;
  turnRemainingMs?: number | null;
  turnDurationMs?: number;
}
```
In `server/src/types.ts`, add `TurnTimerMeta` to the re-export list.

- [ ] **Step 4: Implement `isTurnTimeoutActive` and `getTurnTimerMeta` in `server/src/gameService.ts`**

In `server/src/gameService.ts`:
```ts
import type { TurnTimerMeta } from './types';

export function isTurnTimeoutActive(instance: GameInstance): boolean {
  if ((instance.state as { winner?: unknown })?.winner != null) return false;
  if (instance.gameType === 'snakes-ladders') return true;
  if (instance.gameType === 'minesweeper' || instance.gameType === 'sea-battle') {
    return (instance.state as { phase?: string })?.phase === 'playing';
  }
  return false;
}

export function getTurnTimerMeta(instance: GameInstance, now = Date.now()): TurnTimerMeta | null {
  if (!isTurnTimeoutActive(instance)) return null;
  const elapsed = Math.max(0, now - (instance.lastActionAt ?? now));
  return {
    turnDurationMs: TURN_TIMEOUT_MS,
    turnRemainingMs: Math.max(0, TURN_TIMEOUT_MS - elapsed),
  };
}
```

In `processTimeouts` (`server/src/gameService.ts`), replace the inline winner/hangman/phase checks with:
```ts
    if (!isTurnTimeoutActive(instance)) continue;
```
And pass `getTimerMeta: (inst) => getTurnTimerMeta(inst, now)` to `dispatchEngineEvents(...)`.
In `finishImmediateMidGameExit` (`server/src/gameService.ts`), update the `turn` emit:
```ts
    if (nextId) {
      const timerMeta = getTurnTimerMeta(game);
      io.to(roomId).emit('game:action', { type: 'turn', nextPlayerId: nextId, ...(timerMeta ?? {}) });
    }
```

- [ ] **Step 5: Wire `getTimerMeta` in `server/src/broadcaster.ts` and `server/src/socketHandlers.ts`**

In `server/src/broadcaster.ts`:
- Import `type { TurnTimerMeta }` from `./types`.
- Add `getTimerMeta?: (instance: GameInstance) => TurnTimerMeta | null;` to `dispatchEngineEvents`'s `opts`.
- In `case 'revealResult' / 'turnChange'`:
  ```ts
  const timerMeta = (event.type === 'turnChange' || event.type === 'revealResult')
    ? (opts.getTimerMeta?.(instance) ?? null)
    : null;
  io.to(instance.roomId).emit(
    'game:action',
    event.type === 'turnChange'
      ? { type: 'turn', ...event.data, ...(timerMeta ?? {}) }
      : { type: event.type, ...event.data, ...(timerMeta ?? {}) },
  );
  ```
- In `case 'gameStart'`:
  ```ts
  if (firstTurn) {
    const timerMeta = opts.getTimerMeta?.(instance) ?? null;
    io.to(instance.roomId).emit('game:action', { type: 'turn', nextPlayerId: firstTurn, ...(timerMeta ?? {}) });
  }
  ```

In `server/src/socketHandlers.ts`:
- Import `getTurnTimerMeta` from `./gameService`.
- In `room:sync`:
  ```ts
  let turnRemainingMs: number | null = null;
  let turnDurationMs: number | undefined;
  if (instance && engine && (memberRoom.state === 'playing' || memberRoom.state === 'finished')) {
    gameSnapshot = stateForClient(instance.gameType, instance.state, socket.id);
    turnPlayerId = computeNextTurnId(instance) ?? undefined;
    const timerMeta = getTurnTimerMeta(instance);
    if (timerMeta) {
      turnRemainingMs = timerMeta.turnRemainingMs;
      turnDurationMs = timerMeta.turnDurationMs;
    }
  }
  callback({ ok: true, room: memberRoom, gameState: gameSnapshot, turnPlayerId, turnRemainingMs, turnDurationMs });
  ```
- In `game:action`, pass `getTimerMeta: (inst) => getTurnTimerMeta(inst)` to `dispatchEngineEvents(...)`.
- In `launchGame`:
  ```ts
  const currentPlayerId = computeNextTurnId(instance);
  if (currentPlayerId) {
    const timerMeta = getTurnTimerMeta(instance);
    io.to(roomData.id).emit('game:action', { type: 'turn', nextPlayerId: currentPlayerId, ...(timerMeta ?? {}) });
  }
  ```

- [ ] **Step 6: Run server tests & typecheck**

Run: `cd server && npx tsc --noEmit && npm test`
Expected: PASS — exit 0, 101/101 tests pass.

- [ ] **Step 7: Commit**

```bash
git add shared/types.ts server/src/types.ts server/src/gameService.ts server/src/broadcaster.ts server/src/socketHandlers.ts server/src/__tests__/timeout.test.ts
git commit -m "feat(server): expose relative turn timer metadata on SyncAck and turn/reveal events"
```

---

### Task 2: Frontend Pure Utilities (`turnUtils.ts`, `clipboard.ts`) & Unit Tests

**Files:**
- Modify: `frontend/src/types/index.ts:1-7`
- Create: `frontend/src/lib/turnUtils.ts`
- Create: `frontend/src/lib/clipboard.ts`
- Create: `frontend/src/__tests__/ux-visibility.test.ts`

**Interfaces:**
- Consumes: `GameType`, `Player`, `TurnTimerMeta` from `@/types`
- Produces:
  - `frontend/src/lib/turnUtils.ts`:
    - `resolveTurnPlayerId(gameType: GameType | null, gameState: unknown): string | null`
    - `getCountdownDisplay(remainingMs: number): { seconds: number; urgency: 'normal' | 'warning' | 'critical' }`
    - `formatPlayerLabel(player: Pick<Player, 'emoji' | 'nickname'> | undefined, fallback?: string): string`
    - `formatTimeoutMessage(player: Pick<Player, 'emoji' | 'nickname'> | undefined, timedOutAction: string): string`
  - `frontend/src/lib/clipboard.ts`:
    - `copyTextToClipboard(text: string): Promise<boolean>`

- [ ] **Step 1: Write the failing frontend unit tests in `frontend/src/__tests__/ux-visibility.test.ts`**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveTurnPlayerId,
  getCountdownDisplay,
  formatPlayerLabel,
  formatTimeoutMessage,
} from '../lib/turnUtils';
import { copyTextToClipboard } from '../lib/clipboard';

describe('turnUtils (Paket 1)', () => {
  it('resolves turn player id across all 4 games and respects config/setup phases', () => {
    assert.equal(
      resolveTurnPlayerId('snakes-ladders', {
        players: [{ id: 'a' }, { id: 'b' }],
        currentTurn: 1,
        winner: null,
      }),
      'b',
    );
    assert.equal(
      resolveTurnPlayerId('minesweeper', {
        phase: 'config',
        playerOrder: ['a', 'b'],
        currentTurn: 0,
        winner: null,
      }),
      null,
    );
    assert.equal(
      resolveTurnPlayerId('minesweeper', {
        phase: 'playing',
        playerOrder: ['a', 'b'],
        currentTurn: 1,
        winner: null,
      }),
      'b',
    );
    assert.equal(
      resolveTurnPlayerId('hangman', {
        phase: 'playing',
        playerOrder: ['a', 'b'],
        currentTurn: 0,
        winner: null,
      }),
      'a',
    );
    assert.equal(
      resolveTurnPlayerId('sea-battle', {
        phase: 'setup',
        currentTurn: 'a',
        winner: null,
      }),
      null,
    );
    assert.equal(
      resolveTurnPlayerId('sea-battle', {
        phase: 'playing',
        currentTurn: 'b',
        winner: null,
      }),
      'b',
    );
    assert.equal(
      resolveTurnPlayerId('snakes-ladders', {
        players: [{ id: 'a' }],
        currentTurn: 0,
        winner: 'a',
      }),
      null,
    );
  });

  it('computes ceiling seconds and urgency tiers accurately', () => {
    assert.deepEqual(getCountdownDisplay(45_200), { seconds: 46, urgency: 'normal' });
    assert.deepEqual(getCountdownDisplay(20_000), { seconds: 20, urgency: 'warning' });
    assert.deepEqual(getCountdownDisplay(10_000), { seconds: 10, urgency: 'critical' });
    assert.deepEqual(getCountdownDisplay(-500), { seconds: 0, urgency: 'critical' });
  });

  it('formats player labels and timeout toast messages cleanly', () => {
    assert.equal(formatPlayerLabel({ emoji: '🦊', nickname: 'Menza' }), '🦊 Menza');
    assert.equal(formatPlayerLabel(undefined, 'Lawan'), 'Lawan');
    assert.equal(
      formatTimeoutMessage({ emoji: '🐢', nickname: 'Budi' }, 'roll'),
      '⏰ Waktu 🐢 Budi habis — dadu dilempar otomatis!',
    );
    assert.equal(
      formatTimeoutMessage({ emoji: '🐢', nickname: 'Budi' }, 'pass'),
      '⏰ Waktu 🐢 Budi habis — giliran dilewati!',
    );
  });
});

describe('copyTextToClipboard (Paket 1)', () => {
  it('returns false safely when neither navigator.clipboard nor document is available', async () => {
    const ok = await copyTextToClipboard('482910');
    assert.equal(ok, false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend && ..\server\node_modules\.bin\tsx --test src/__tests__/ux-visibility.test.ts`
Expected: FAIL (`Cannot find module '../lib/turnUtils'`).

- [ ] **Step 3: Re-export `TurnTimerMeta` in `frontend/src/types/index.ts` and implement `turnUtils.ts` + `clipboard.ts`**

In `frontend/src/types/index.ts`, add `TurnTimerMeta` to the re-exports.

Create `frontend/src/lib/turnUtils.ts`:
```ts
import type { GameType, Player } from '@/types';

export type CountdownUrgency = 'normal' | 'warning' | 'critical';

export function resolveTurnPlayerId(gameType: GameType | null, gameState: unknown): string | null {
  if (!gameType || !gameState || typeof gameState !== 'object') return null;
  const s = gameState as {
    winner?: unknown;
    phase?: string;
    currentTurn?: number | string;
    players?: { id: string }[];
    playerOrder?: string[];
  };
  if (s.winner != null) return null;

  if (gameType === 'snakes-ladders') {
    if (Array.isArray(s.players) && typeof s.currentTurn === 'number') {
      return s.players[s.currentTurn]?.id ?? null;
    }
    return null;
  }

  if (gameType === 'hangman' || gameType === 'minesweeper') {
    if (s.phase !== 'playing') return null;
    if (Array.isArray(s.playerOrder) && typeof s.currentTurn === 'number') {
      return s.playerOrder[s.currentTurn] ?? null;
    }
    return null;
  }

  if (gameType === 'sea-battle') {
    if (s.phase !== 'playing') return null;
    return typeof s.currentTurn === 'string' && s.currentTurn.length > 0 ? s.currentTurn : null;
  }

  return null;
}

export function getCountdownDisplay(remainingMs: number): { seconds: number; urgency: CountdownUrgency } {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const urgency: CountdownUrgency =
    seconds <= 10 ? 'critical' : seconds <= 20 ? 'warning' : 'normal';
  return { seconds, urgency };
}

export function formatPlayerLabel(
  player: Pick<Player, 'emoji' | 'nickname'> | undefined,
  fallback = 'Pemain',
): string {
  if (!player) return fallback;
  return `${player.emoji} ${player.nickname}`.trim();
}

export function formatTimeoutMessage(
  player: Pick<Player, 'emoji' | 'nickname'> | undefined,
  timedOutAction: string,
): string {
  const label = formatPlayerLabel(player, 'Pemain');
  return timedOutAction === 'roll'
    ? `⏰ Waktu ${label} habis — dadu dilempar otomatis!`
    : `⏰ Waktu ${label} habis — giliran dilewati!`;
}
```

Create `frontend/src/lib/clipboard.ts`:
```ts
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy execCommand fallback below.
    }
  }

  if (typeof document === 'undefined') return false;

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run frontend unit tests & typecheck**

Run: `cd frontend && npx tsc --noEmit && ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts`
Expected: PASS — exit 0, 11/11 frontend tests pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/types/index.ts frontend/src/lib/turnUtils.ts frontend/src/lib/clipboard.ts frontend/src/__tests__/ux-visibility.test.ts
git commit -m "feat(frontend): add turnUtils and clipboard fallback helpers with unit tests"
```

---

### Task 3: `useTurnStatus` Hook, `TurnStatusBar`, and `CopyRoomActions`

**Files:**
- Create: `frontend/src/hooks/useTurnStatus.ts`
- Create: `frontend/src/components/room/TurnStatusBar.tsx`
- Create: `frontend/src/components/room/CopyRoomActions.tsx`

**Interfaces:**
- Consumes: `resolveTurnPlayerId`, `getCountdownDisplay`, `formatPlayerLabel`, `formatTimeoutMessage` (`@/lib/turnUtils`); `copyTextToClipboard` (`@/lib/clipboard`); `Player`, `GameType`, `ServerToClientEvents`, `ClientToServerEvents` (`@/types`).
- Produces:
  - `export interface SyncTurnMeta { turnPlayerId?: string; turnRemainingMs?: number | null; turnDurationMs?: number; }`
  - `export function useTurnStatus(opts: UseTurnStatusOptions): TurnStatusState`
  - `export default function TurnStatusBar(props: TurnStatusBarProps): JSX.Element | null`
  - `export default function CopyRoomActions(props: { pin: string }): JSX.Element`

- [ ] **Step 1: Create `frontend/src/hooks/useTurnStatus.ts`**

```ts
'use client';

import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { ClientToServerEvents, GameType, Player, ServerToClientEvents } from '@/types';
import { formatTimeoutMessage, resolveTurnPlayerId } from '@/lib/turnUtils';

export interface SyncTurnMeta {
  turnPlayerId?: string;
  turnRemainingMs?: number | null;
  turnDurationMs?: number;
}

export interface UseTurnStatusOptions {
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  gameType: GameType | null;
  initialGameState: unknown;
  initialSyncTurn: SyncTurnMeta | null;
  players: Player[];
  myId: string | null;
  isGameOver: boolean;
}

export interface TurnStatusState {
  turnPlayerId: string | null;
  activePlayer: Player | undefined;
  isMyTurn: boolean;
  pausedForDisconnect: boolean;
  remainingMs: number | null;
  durationMs: number;
  timeoutToast: string | null;
}

const DEFAULT_TIMEOUT_MS = 90_000;

export function useTurnStatus({
  socket,
  gameType,
  initialGameState,
  initialSyncTurn,
  players,
  myId,
  isGameOver,
}: UseTurnStatusOptions): TurnStatusState {
  const [turnPlayerId, setTurnPlayerId] = useState<string | null>(
    () => initialSyncTurn?.turnPlayerId ?? resolveTurnPlayerId(gameType, initialGameState),
  );
  const [remainingMs, setRemainingMs] = useState<number | null>(
    () => (typeof initialSyncTurn?.turnRemainingMs === 'number' ? initialSyncTurn.turnRemainingMs : null),
  );
  const [durationMs, setDurationMs] = useState<number>(
    () => initialSyncTurn?.turnDurationMs ?? (typeof initialSyncTurn?.turnRemainingMs === 'number' ? DEFAULT_TIMEOUT_MS : 0),
  );
  const [timeoutToast, setTimeoutToast] = useState<string | null>(null);

  const deadlineRef = useRef<number | null>(
    typeof initialSyncTurn?.turnRemainingMs === 'number'
      ? performance.now() + initialSyncTurn.turnRemainingMs
      : null,
  );
  const playersRef = useRef(players);
  useEffect(() => {
    playersRef.current = players;
  }, [players]);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Re-hydrate when initialSyncTurn or initialGameState arrives after mount.
  useEffect(() => {
    if (initialSyncTurn?.turnPlayerId) {
      setTurnPlayerId(initialSyncTurn.turnPlayerId);
    } else if (initialGameState) {
      const fromSnapshot = resolveTurnPlayerId(gameType, initialGameState);
      if (fromSnapshot) setTurnPlayerId(fromSnapshot);
    }
    if (typeof initialSyncTurn?.turnRemainingMs === 'number') {
      deadlineRef.current = performance.now() + initialSyncTurn.turnRemainingMs;
      setRemainingMs(initialSyncTurn.turnRemainingMs);
      setDurationMs(initialSyncTurn.turnDurationMs ?? DEFAULT_TIMEOUT_MS);
    }
  }, [initialSyncTurn, initialGameState, gameType]);

  // Listen to authoritative turn, chain reveal, timeout, and game-over events.
  useEffect(() => {
    if (!socket) return;

    const onAction = (raw: unknown) => {
      const action = raw as {
        type?: string;
        nextPlayerId?: string;
        who?: string;
        timedOutAction?: string;
        turnRemainingMs?: number;
        turnDurationMs?: number;
      };

      if (action.type === 'turn') {
        if (typeof action.nextPlayerId === 'string') {
          setTurnPlayerId(action.nextPlayerId);
        }
        if (typeof action.turnRemainingMs === 'number') {
          deadlineRef.current = performance.now() + action.turnRemainingMs;
          setRemainingMs(action.turnRemainingMs);
          setDurationMs(action.turnDurationMs ?? DEFAULT_TIMEOUT_MS);
        } else {
          deadlineRef.current = null;
          setRemainingMs(null);
          setDurationMs(0);
        }
        return;
      }

      if (action.type === 'revealResult' && typeof action.turnRemainingMs === 'number') {
        deadlineRef.current = performance.now() + action.turnRemainingMs;
        setRemainingMs(action.turnRemainingMs);
        setDurationMs(action.turnDurationMs ?? DEFAULT_TIMEOUT_MS);
        return;
      }

      if (action.type === 'turnTimeout') {
        const whoPlayer = playersRef.current.find((p) => p.id === action.who);
        setTimeoutToast(formatTimeoutMessage(whoPlayer, action.timedOutAction ?? 'pass'));
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => {
          setTimeoutToast(null);
          toastTimerRef.current = null;
        }, 4000);
      }
    };

    const onOver = () => {
      deadlineRef.current = null;
      setRemainingMs(null);
    };

    socket.on('game:action', onAction);
    socket.on('game:over', onOver);
    return () => {
      socket.off('game:action', onAction);
      socket.off('game:over', onOver);
    };
  }, [socket]);

  const activePlayer = turnPlayerId ? players.find((p) => p.id === turnPlayerId) : undefined;
  const pausedForDisconnect = Boolean(activePlayer?.disconnected);

  // Stop timer immediately on game over.
  useEffect(() => {
    if (isGameOver) {
      deadlineRef.current = null;
      setRemainingMs(null);
    }
  }, [isGameOver]);

  // Smooth 250ms countdown; freezes remainingMs while active player is disconnected.
  const hasActiveTimer = remainingMs !== null && durationMs > 0;
  useEffect(() => {
    if (!hasActiveTimer || isGameOver || pausedForDisconnect) return;
    if (deadlineRef.current === null && remainingMs !== null) {
      deadlineRef.current = performance.now() + remainingMs;
    }
    const id = setInterval(() => {
      if (deadlineRef.current === null) return;
      const left = Math.max(0, deadlineRef.current - performance.now());
      setRemainingMs(left);
    }, 250);
    return () => {
      clearInterval(id);
      if (deadlineRef.current !== null) {
        const frozen = Math.max(0, deadlineRef.current - performance.now());
        deadlineRef.current = null;
        setRemainingMs(frozen);
      }
    };
    // Intentionally depend on timer lifecycle flags, not per-tick remainingMs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActiveTimer, isGameOver, pausedForDisconnect]);

  return {
    turnPlayerId,
    activePlayer,
    isMyTurn: Boolean(turnPlayerId && myId && turnPlayerId === myId),
    pausedForDisconnect,
    remainingMs,
    durationMs,
    timeoutToast,
  };
}
```

- [ ] **Step 2: Create `frontend/src/components/room/TurnStatusBar.tsx`**

```tsx
'use client';

import { AnimatePresence, motion } from 'framer-motion';
import type { Socket } from 'socket.io-client';
import type { ClientToServerEvents, GameType, Player, ServerToClientEvents } from '@/types';
import { formatPlayerLabel, getCountdownDisplay } from '@/lib/turnUtils';
import { useTurnStatus, type SyncTurnMeta } from '@/hooks/useTurnStatus';

interface TurnStatusBarProps {
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  gameType: GameType | null;
  initialGameState: unknown;
  initialSyncTurn: SyncTurnMeta | null;
  players: Player[];
  myId: string | null;
  isGameOver: boolean;
}

export default function TurnStatusBar(props: TurnStatusBarProps) {
  const {
    turnPlayerId,
    activePlayer,
    isMyTurn,
    pausedForDisconnect,
    remainingMs,
    durationMs,
    timeoutToast,
  } = useTurnStatus(props);

  if (!turnPlayerId && !timeoutToast) return null;
  if (props.isGameOver && !timeoutToast) return null;

  const timerActive = remainingMs !== null && durationMs > 0 && !props.isGameOver;
  const countdown = timerActive ? getCountdownDisplay(remainingMs) : null;
  const pct = timerActive ? Math.max(0, Math.min(100, (remainingMs / durationMs) * 100)) : 0;

  const activeLabel = formatPlayerLabel(activePlayer, 'Pemain');

  const timerPillClass =
    countdown?.urgency === 'critical'
      ? 'bg-red-100 text-red-600 animate-pulse'
      : countdown?.urgency === 'warning'
        ? 'bg-warning text-amber-800'
        : 'bg-cute-bg text-cute-text';

  const barFillClass =
    countdown?.urgency === 'critical'
      ? 'bg-red-400'
      : countdown?.urgency === 'warning'
        ? 'bg-amber-400'
        : 'bg-primary';

  return (
    <div className="mb-3 space-y-2">
      {turnPlayerId && !props.isGameOver && (
        <div className="bg-white rounded-cute shadow-soft px-4 py-2.5 border border-pink-100">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            {pausedForDisconnect ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-bold bg-warning text-amber-900">
                ⏳ Menunggu {activeLabel} menyambung ulang...
              </span>
            ) : isMyTurn ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-bold bg-success text-cute-text">
                🎯 Giliranmu! {activePlayer?.emoji ?? ''}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs sm:text-sm font-bold bg-cute-bg text-cute-text">
                Giliran {activeLabel}
              </span>
            )}

            {countdown && (
              <span
                aria-label={`Sisa waktu ${countdown.seconds} detik`}
                className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs sm:text-sm font-mono font-bold ${timerPillClass}`}
              >
                ⏱️ {countdown.seconds}d
              </span>
            )}
          </div>

          {timerActive && (
            <div className="mt-2 h-1.5 w-full bg-pink-50 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-200 ${barFillClass}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>
      )}

      <AnimatePresence>
        {timeoutToast && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="bg-warning text-amber-900 px-4 py-2 rounded-cute text-xs sm:text-sm font-bold text-center shadow-soft"
          >
            {timeoutToast}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
```

- [ ] **Step 3: Create `frontend/src/components/room/CopyRoomActions.tsx`**

```tsx
'use client';

import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '@/lib/clipboard';

interface CopyRoomActionsProps {
  pin: string;
}

export default function CopyRoomActions({ pin }: CopyRoomActionsProps) {
  const [copiedTarget, setCopiedTarget] = useState<'pin' | 'link' | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const triggerCopy = async (target: 'pin' | 'link', value: string) => {
    const ok = await copyTextToClipboard(value);
    if (!ok) return;
    setCopiedTarget(target);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopiedTarget(null);
      timerRef.current = null;
    }, 2000);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 mt-1.5">
      <span className="text-cute-muted text-sm">Kode ruang:</span>
      <button
        type="button"
        onClick={() => void triggerCopy('pin', pin)}
        title="Klik untuk menyalin kode PIN"
        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-pink-50 hover:bg-pink-100 border border-pink-200 transition-colors cursor-pointer"
      >
        <span className="font-mono font-bold text-primary text-base">{pin}</span>
        {copiedTarget === 'pin' && (
          <span className="text-xs font-bold text-emerald-600">✅ Tersalin!</span>
        )}
      </button>
      <button
        type="button"
        onClick={() => void triggerCopy('link', window.location.href)}
        className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold transition-all cursor-pointer ${
          copiedTarget === 'link'
            ? 'bg-success text-cute-text'
            : 'bg-secondary/30 hover:bg-secondary/50 text-cute-text'
        }`}
      >
        {copiedTarget === 'link' ? '✅ Link Tersalin!' : '📋 Salin Link'}
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Verify frontend typecheck & lint**

Run: `cd frontend && npx tsc --noEmit && npm run lint`
Expected: PASS — 0 errors, 0 warnings.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/hooks/useTurnStatus.ts frontend/src/components/room/TurnStatusBar.tsx frontend/src/components/room/CopyRoomActions.tsx
git commit -m "feat(frontend): add TurnStatusBar, useTurnStatus, and CopyRoomActions components"
```

---

### Task 4: Non-Host Config Waiting Screens & Real Identity in Hangman & Minesweeper

**Files:**
- Modify: `frontend/src/components/games/hangman/HangmanContainer.tsx`
- Modify: `frontend/src/components/games/minesweeper/MinesweeperContainer.tsx`

**Interfaces:**
- Consumes: `Player` from `@/types`; `formatPlayerLabel` from `@/lib/turnUtils`.
- Produces:
  - `HangmanContainer` accepts `players?: Player[]` and `isHost?: boolean`.
  - `MinesweeperContainer` accepts `players?: Player[]` and `isHost?: boolean`.

- [ ] **Step 1: Update `frontend/src/components/games/hangman/HangmanContainer.tsx`**

1. Add `players?: Player[]; isHost?: boolean;` to `Props` (default `players = []`, `isHost = true` so standalone usage keeps working).
2. Derive `hostPlayer = players.find((p) => p.isHost)`.
3. In `handleAction` (`action.type === 'turn'`): use a `playersRef` to set `setMessage(action.nextPlayerId === myId ? 'Giliranmu! Tebak satu huruf' : \`Giliran ${formatPlayerLabel(playersRef.current.find((p) => p.id === action.nextPlayerId), 'pemain lain')}...\`)`.
4. In the `config` early return, if `!isHost`:
   ```tsx
   if (!isHost) {
     return (
       <div className="max-w-md mx-auto bg-white rounded-cute shadow-soft p-8 text-center space-y-4">
         <p className="text-4xl">💀</p>
         <h2 className="text-xl font-bold text-cute-text">Hangman Co-op</h2>
         <p className="text-cute-muted text-sm animate-pulse">
           ⏳ Menunggu {formatPlayerLabel(hostPlayer, 'Host')} memilih bahasa...
         </p>
       </div>
     );
   }
   ```
5. In the playing view turn subtitle: replace `'pemain lain'` with `formatPlayerLabel(activeTurnPlayer, 'pemain lain')`.

- [ ] **Step 2: Update `frontend/src/components/games/minesweeper/MinesweeperContainer.tsx`**

1. Add `players?: Player[]; isHost?: boolean;` to `Props` (default `players = []`, `isHost = true`).
2. Derive `hostPlayer = players.find((p) => p.isHost)`.
3. In the `config` early return, if `!isHost`:
   ```tsx
   if (!isHost) {
     return (
       <div className="max-w-md mx-auto bg-white rounded-cute shadow-soft p-8 text-center space-y-4">
         <p className="text-4xl">💣</p>
         <h2 className="text-xl font-bold text-cute-text">Minesweeper Co-op</h2>
         <p className="text-cute-muted text-sm animate-pulse">
           ⏳ Menunggu {formatPlayerLabel(hostPlayer, 'Host')} mengatur papan...
         </p>
       </div>
     );
   }
   ```
4. In the playing view scoreboard pill: derive `activePlayerId = view.playerOrder?.[view.currentTurn]` and `activePlayer = players.find((p) => p.id === activePlayerId)`, and replace `'Giliran lawan'` with `Giliran ${formatPlayerLabel(activePlayer, 'rekan tim')}`.

- [ ] **Step 3: Run frontend typecheck & lint**

Run: `cd frontend && npx tsc --noEmit && npm run lint`
Expected: PASS — 0 errors, 0 warnings.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/games/hangman/HangmanContainer.tsx frontend/src/components/games/minesweeper/MinesweeperContainer.tsx
git commit -m "feat(frontend): add non-host config waiting screens and real player labels in Hangman and Minesweeper"
```

---

### Task 5: Real Player Identity & Reconnect Badges in Snakes & Ladders and Sea Battle

**Files:**
- Modify: `frontend/src/components/games/snakes-ladders/SnakesLaddersContainer.tsx`
- Modify: `frontend/src/components/games/sea-battle/SeaBattleContainer.tsx`

**Interfaces:**
- Consumes: `Player` from `@/types`; `formatPlayerLabel` from `@/lib/turnUtils`.
- Produces:
  - `SnakesLaddersContainer` accepts `players?: Player[]`.
  - `SeaBattleContainer` accepts `players?: Player[]`.

- [ ] **Step 1: Update `frontend/src/components/games/snakes-ladders/SnakesLaddersContainer.tsx`**

1. Add `players?: Player[];` to `Props` (destructured as `players: roomPlayers = []`), keep `roomPlayersRef` in sync for `handleAction`.
2. In `handleAction` (`turn` / `turnChange`): display `Menunggu giliran ${formatPlayerLabel(roomPlayersRef.current.find((p) => p.id === nextId), 'pemain lain')}...`.
3. In the scoreboard cards:
   ```tsx
   {players.map((p, i) => {
     const rp = roomPlayers.find((r) => r.id === p.id);
     const isMe = p.id === myId;
     const name = rp ? `${rp.emoji} ${rp.nickname}${isMe ? ' (Kamu)' : ''}` : (isMe ? 'Kamu' : `Pemain ${i + 1}`);
     return (
       <div
         key={p.id}
         className={`px-4 py-2 rounded-cute border-2 transition-all ${
           i === safeCurrentTurn ? 'border-primary bg-pink-50 shadow-soft scale-105' : 'border-gray-100 bg-white'
         }`}
         style={{ borderColor: i === safeCurrentTurn ? p.color : undefined }}
       >
         <p className="font-bold text-sm" style={{ color: p.color }}>
           {name}
         </p>
         <p className="text-xs text-cute-muted">
           Tile: {p.position + 1}
           {rp?.disconnected && <span className="ml-1.5 text-amber-600 font-semibold">⚡ Reconnect...</span>}
         </p>
       </div>
     );
   })}
   ```

- [ ] **Step 2: Update `frontend/src/components/games/sea-battle/SeaBattleContainer.tsx`**

1. Add `players?: Player[];` to `Props` (default `players = []`), keep `playersRef` in sync.
2. Compute `opponent = players.find((p) => p.id !== myId)` and `opponentLabel = formatPlayerLabel(opponent, 'Lawan')`.
3. Replace the enemy grid heading `<h3 className="font-bold text-cute-text mb-2">🎯 Lawan</h3>` with:
   ```tsx
   <h3 className="font-bold text-cute-text mb-2">
     🎯 {opponentLabel}
     {opponent?.disconnected && (
       <span className="ml-2 text-xs font-semibold text-amber-600">⚡ Reconnect...</span>
     )}
   </h3>
   ```
4. In `handleAction` (`turn`): display `Menunggu giliran ${formatPlayerLabel(playersRef.current.find((p) => p.id === action.nextPlayerId), 'lawan')}...`.

- [ ] **Step 3: Run frontend typecheck & lint**

Run: `cd frontend && npx tsc --noEmit && npm run lint`
Expected: PASS — 0 errors, 0 warnings.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/games/snakes-ladders/SnakesLaddersContainer.tsx frontend/src/components/games/sea-battle/SeaBattleContainer.tsx
git commit -m "feat(frontend): show real player emoji, nickname, and reconnect badges in Snakes & Ladders and Sea Battle"
```

---

### Task 6: Wire `useRoom.ts` & `RoomPage` (`TurnStatusBar`, `CopyRoomActions`, Props)

**Files:**
- Modify: `frontend/src/hooks/useRoom.ts:35-55,155-190`
- Modify: `frontend/src/app/room/[pin]/page.tsx:15-160,210-360`

**Interfaces:**
- Consumes: `TurnStatusBar`, `CopyRoomActions`, `SyncTurnMeta` (`@/hooks/useTurnStatus`), updated `players`/`isHost` props on all 4 game containers.
- Produces: End-to-end wired `RoomPage` and `useRoom().syncRoom`.

- [ ] **Step 1: Update `frontend/src/hooks/useRoom.ts` to forward `SyncTurnMeta`**

```ts
import type { SyncTurnMeta } from '@/hooks/useTurnStatus';

// In UseRoomReturn:
syncRoom: (
  pin: string,
  onGameState?: (state: unknown, turnMeta?: SyncTurnMeta) => void,
  onSettled?: (ok: boolean) => void,
) => void;

// Inside syncRoom ack handler:
if (onGameState && response.gameState != null) {
  onGameState(response.gameState, {
    turnPlayerId: response.turnPlayerId,
    turnRemainingMs: response.turnRemainingMs,
    turnDurationMs: response.turnDurationMs,
  });
}
```

- [ ] **Step 2: Wire `TurnStatusBar`, `CopyRoomActions`, `syncTurnMeta`, `players`, and `isHost` in `frontend/src/app/room/[pin]/page.tsx`**

1. Import `TurnStatusBar`, `CopyRoomActions`, and `type { SyncTurnMeta }`.
2. Add `const [syncTurnMeta, setSyncTurnMeta] = useState<SyncTurnMeta | null>(null);`.
3. In both `syncRoom` calls (`mount` and `setRoomNullThenSync`), capture `turnMeta` into `setSyncTurnMeta(turnMeta ?? null)`.
4. Reset `setSyncTurnMeta(null)` in `onStarted`, reconnect effect, `handleLeave`, and `handleReturnToLobby`.
5. Render `<TurnStatusBar key={`turn-${gameSession}`} socket={socket} gameType={room.gameType} initialGameState={gameState} initialSyncTurn={syncTurnMeta} players={players} myId={myId} isGameOver={gameWinner != null} />` right above `<div key={gameSession}>` inside `<div className="flex-1">`.
6. Pass `players={players}` to all 4 containers and `isHost={isHost}` to `HangmanContainer` and `MinesweeperContainer`.
7. Replace the old inline PIN + clipboard `<p>` in the lobby header with `<CopyRoomActions pin={pin} />`.

- [ ] **Step 3: Run frontend typecheck & lint**

Run: `cd frontend && npx tsc --noEmit && npm run lint`
Expected: PASS — 0 errors, 0 warnings.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/hooks/useRoom.ts frontend/src/app/room/[pin]/page.tsx
git commit -m "feat(frontend): wire TurnStatusBar, CopyRoomActions, and player/host props in RoomPage"
```

---

### Task 7: Full End-to-End Verification Gate

**Files:**
- Verify all touched files across `shared/`, `server/`, and `frontend/`.

- [ ] **Step 1: Run full server verification**

Run: `cd server && npx tsc --noEmit && npm run build && npm test`
Expected: PASS — exit 0, 10/10 test files, 101/101 tests passed.

- [ ] **Step 2: Run full frontend verification**

Run: `cd frontend && npx tsc --noEmit && npm run lint && ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts && npm run build`
Expected: PASS — exit 0, 0 ESLint warnings/errors, 11/11 frontend tests passed, Next.js production build succeeds.

- [ ] **Step 3: Review `git status` and `git diff --stat`**

Run: `git status -sb`
Expected: No stray temporary files or unintended changes.
