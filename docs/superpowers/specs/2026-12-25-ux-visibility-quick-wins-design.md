# Paket 1: UX & Visibilitas Quick Wins — Design Spec

**Date:** 2026-12-25  
**Status:** Approved  
**Path:** Architectural (`shared/` + `server/` + `frontend/`)

---

## 1. Goal & Scope

Deliver four high-impact multiplayer UX improvements across GameVille without altering game rules or adding new Socket.IO event names:

1. **Turn Countdown Timer (90s) + `turnTimeout` Toast (`TurnStatusBar`):** Display relative countdown (`turnRemainingMs`) strictly when server auto-timeout is active (`snakes-ladders`, `minesweeper` playing, `sea-battle` playing), pause cleanly when the active player is `disconnected`, and surface a transient toast on `turnTimeout`.
2. **Non-Host Config Waiting Screen (Hangman & Minesweeper):** Show a non-interactive waiting card with the host's emoji & nickname while the host configures the game, reacting immediately if host ownership transfers.
3. **Real Player Identity Across All 4 Games:** Replace generic labels (`"Pemain 1"`, `"Giliran lawan"`, `"🎯 Lawan"`, `"pemain lain"`) with real `{emoji} {nickname}` and `disconnected` reconnect badges.
4. **Copy Link & PIN Feedback with HTTP/LAN Fallback:** Clickable PIN pill and `"📋 Salin Link"` pill button in the lobby, flipping to `"✅ Tersalin!"` for 2s with a non-HTTPS `execCommand('copy')` fallback.

### Out of Scope (Deferred to Paket 2 / Paket 3)
- Gameplay rule changes (Hangman auto-timeout, custom words, Sea Battle hit bonus, Minesweeper chord reveal, Snakes & Ladders roll-6 extra turn).
- Session leaderboard, host kick/transfer UI, global multi-game SoundFx, Web Share API, backend hosting migration.

---

## 2. Global Constraints

- **TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true` across `server/` and `frontend/`.
- **Styling:** Tailwind CSS only (no CSS modules, styled-components, or new UI libraries). Design tokens: `primary #FF9BB5`, `secondary #A8D8EA`, `accent #FFD3B6`, `success #B5EAD7`, `warning #FFDAC1`, `cute.bg #FFF5F7`, `cute.surface #FFFFFF`, `cute.text #4A4A4A`, `cute.muted #9CA3AF`.
- **Language:** Indonesian (`id`) user-facing copy matching existing UI.
- **Socket Singleton:** Never disconnect the singleton socket on unmount; always `socket.off(event, namedHandler)`.
- **Zero New Dependencies:** Use existing packages and Node's built-in `node:test` (`tsx --test`) for frontend unit tests, Vitest for server tests.
- **Backward Compatibility:** All 98 existing server tests and 7 existing frontend tests must remain green.

---

## 3. Architecture & Data Flow (Approach A)

### 3.1 Shared Contract (`shared/types.ts`)

Add optional turn timer metadata to `SyncAck` and export `TurnTimerMeta`:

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

Re-export `TurnTimerMeta` from `server/src/types.ts` and `frontend/src/types/index.ts`.

### 3.2 Server Timer Metadata (`server/src/gameService.ts`, `broadcaster.ts`, `socketHandlers.ts`)

1. **`isTurnTimeoutActive(instance: GameInstance): boolean`** (single source of truth in `gameService.ts`, reused by `processTimeouts`):
   - Returns `false` if `(instance.state as { winner?: unknown })?.winner != null`.
   - Returns `true` for `'snakes-ladders'`.
   - Returns `phase === 'playing'` for `'minesweeper'` and `'sea-battle'`.
   - Returns `false` for `'hangman'` and any unknown game type.
2. **`getTurnTimerMeta(instance: GameInstance, now = Date.now()): TurnTimerMeta | null`**:
   - If `!isTurnTimeoutActive(instance)` returns `null`.
   - Returns `{ turnDurationMs: TURN_TIMEOUT_MS, turnRemainingMs: Math.max(0, TURN_TIMEOUT_MS - (now - (instance.lastActionAt ?? now))) }`.
3. **Wire Attachment Points (Zero New Events):**
   - `socketHandlers.ts` (`room:sync`): attaches `turnRemainingMs: meta?.turnRemainingMs ?? null` and `turnDurationMs: meta?.turnDurationMs` on `SyncAck`.
   - `socketHandlers.ts` (`launchGame`): attaches `...(getTurnTimerMeta(instance) ?? {})` onto the initial `{ type: 'turn', nextPlayerId }` emit.
   - `broadcaster.ts` (`dispatchEngineEvents`): accepts optional `getTimerMeta?: (instance: GameInstance) => TurnTimerMeta | null` and attaches `...(timerMeta ?? {})` to:
     - `turnChange` (`→ { type: 'turn', ...event.data, ...timerMeta }`)
     - `gameStart`'s follow-up `{ type: 'turn', nextPlayerId: firstTurn, ...timerMeta }`
     - `revealResult` (so Minesweeper `tantangan` chain reveals, which reset `lastActionAt` without emitting `turnChange`, reset the client's 90s timer smoothly).
   - `gameService.ts` (`finishImmediateMidGameExit`): attaches `...(getTurnTimerMeta(game) ?? {})` onto the surviving-players `{ type: 'turn', nextPlayerId }` emit.

---

## 4. Frontend Components & Contracts

### 4.1 Pure Utilities

1. **`frontend/src/lib/turnUtils.ts`**
   - `resolveTurnPlayerId(gameType: GameType | null, gameState: unknown): string | null`
     - `snakes-ladders`: `players[currentTurn]?.id ?? null`
     - `hangman` / `minesweeper`: `phase === 'playing' ? (playerOrder[currentTurn] ?? null) : null`
     - `sea-battle`: `phase === 'playing' && typeof currentTurn === 'string' ? currentTurn : null`
   - `getCountdownDisplay(remainingMs: number): { seconds: number; urgency: 'normal' | 'warning' | 'critical' }`
     - `seconds = Math.max(0, Math.ceil(remainingMs / 1000))`
     - `urgency = seconds <= 10 ? 'critical' : seconds <= 20 ? 'warning' : 'normal'`
   - `formatPlayerLabel(player: Pick<Player, 'emoji' | 'nickname'> | undefined, fallback = 'Pemain'): string`
     - Returns `player ? `${player.emoji} ${player.nickname}` : fallback`.
   - `formatTimeoutMessage(player: Pick<Player, 'emoji' | 'nickname'> | undefined, timedOutAction: string): string`
     - `'roll'` → `⏰ Waktu ${label} habis — dadu dilempar otomatis!`
     - Otherwise → `⏰ Waktu ${label} habis — giliran dilewati!`

2. **`frontend/src/lib/clipboard.ts`**
   - `copyTextToClipboard(text: string): Promise<boolean>`
   - Uses `navigator.clipboard.writeText(text)` when available; on rejection or missing `navigator.clipboard` (HTTP/LAN), creates an offscreen readonly `<textarea>`, selects text, calls `document.execCommand('copy')`, removes element, and returns boolean. Never throws.

### 4.2 `useTurnStatus` Hook (`frontend/src/hooks/useTurnStatus.ts`)

- **Inputs:**
  - `socket`, `gameType`, `initialGameState`, `initialSyncTurn: { turnPlayerId?: string; turnRemainingMs?: number | null; turnDurationMs?: number } | null`, `players: Player[]`, `myId: string | null`, `isGameOver: boolean`.
- **State & Behavior:**
  - Tracks `turnPlayerId`, `remainingMs`, `durationMs`, and `timeoutToast`.
  - Initializes from `initialSyncTurn` (falling back to `resolveTurnPlayerId(gameType, initialGameState)` for `turnPlayerId`).
  - Listens to `game:action`:
    - `turn`: updates `turnPlayerId = nextPlayerId`; if `typeof turnRemainingMs === 'number'`, arms deadline (`performance.now() + turnRemainingMs`, `durationMs = turnDurationMs ?? 90_000`); otherwise clears timer (`remainingMs = null`, `durationMs = 0`).
    - `revealResult`: if `typeof turnRemainingMs === 'number'`, re-arms deadline (handles Minesweeper `tantangan` chain).
    - `turnTimeout`: looks up player by `who` in latest `playersRef`, sets `timeoutToast = formatTimeoutMessage(...)`, schedules 4s clear timer (tracked & cleared on unmount).
  - Active player lookup: `activePlayer = players.find(p => p.id === turnPlayerId)`.
  - **Pause on disconnect:** `pausedForDisconnect = Boolean(activePlayer?.disconnected)`. While `pausedForDisconnect || isGameOver || remainingMs === null`, the 250ms tick interval does not run (preserving frozen `remainingMs` when paused, clearing to `null` when `isGameOver`). When `pausedForDisconnect` transitions back to `false` with a non-null `remainingMs`, resumes from `performance.now() + frozenRemainingMs`.

### 4.3 `TurnStatusBar` Component (`frontend/src/components/room/TurnStatusBar.tsx`)

- Rendered in `RoomPage` directly above `<div key={gameSession}>` when `gameActive && room.gameType && !gameWinner`.
- Renders nothing if `!turnPlayerId && !timeoutToast` (keeps Hangman/Minesweeper `config` and Sea Battle `setup` screens clean).
- Layout:
  - Compact white rounded-cute card (`shadow-soft px-4 py-2.5 mb-3`).
  - Top row:
    - Left: Turn indicator (`🎯 Giliranmu!` in `bg-success`, or `⏳ Menunggu ${label} menyambung ulang...` in `bg-warning`, or `Giliran ${label}` in `bg-cute-bg`).
    - Right (only when `timerActive`): Countdown pill `⏱️ ${seconds}d` styled by urgency (`normal`: `bg-cute-bg text-cute-text`, `warning`: `bg-warning text-amber-800`, `critical`: `bg-red-100 text-red-600 animate-pulse`).
  - Bottom bar (only when `timerActive`): Thin 1.5px/6px rounded progress track (`width: ${pct}%`) transitioning smoothly in `bg-primary` / `bg-amber-400` / `bg-red-400`.
  - Transient toast strip below when `timeoutToast` is non-null.

### 4.4 Non-Host Config Waiting Screen & Real Identity in 4 Game Containers

`RoomPage` passes `players={players}` and `isHost={isHost}` (where applicable) to the active container:

1. **Hangman ([HangmanContainer.tsx](file:///c:/Menza/Web%20Game/frontend/src/components/games/hangman/HangmanContainer.tsx)):**
   - Props: add `players?: Player[]`, `isHost?: boolean`.
   - In `config` phase, when `isHost === false`: render waiting card (`💀 Hangman Co-op` + `⏳ Menunggu ${formatPlayerLabel(host, 'Host')} memilih bahasa...` with subtle `animate-pulse`).
   - In `playing` phase: resolve active player label from `players` and display `Giliran ${label}` instead of `'Giliran pemain lain...'` / `'pemain lain'`.
2. **Minesweeper ([MinesweeperContainer.tsx](file:///c:/Menza/Web%20Game/frontend/src/components/games/minesweeper/MinesweeperContainer.tsx)):**
   - Props: add `players?: Player[]`, `isHost?: boolean`.
   - In `config` phase, when `isHost === false`: render waiting card (`💣 Minesweeper Co-op` + `⏳ Menunggu ${formatPlayerLabel(host, 'Host')} mengatur papan...`).
   - In `playing` phase: replace `'Giliran lawan'` with `Giliran ${formatPlayerLabel(activePlayer, 'rekan tim')}`.
3. **Snakes & Ladders ([SnakesLaddersContainer.tsx](file:///c:/Menza/Web%20Game/frontend/src/components/games/snakes-ladders/SnakesLaddersContainer.tsx)):**
   - Props: add `players?: Player[]` (destructured as `roomPlayers`).
   - Scoreboard cards match `gameState.players[i].id` against `roomPlayers`: render `${emoji} ${nickname}${isMe ? ' (Kamu)' : ''}` (fallback `Pemain ${i + 1}`), `Tile: ${p.position + 1}`, and a compact `⚡ Reconnect...` badge when `roomPlayer?.disconnected`.
   - Turn message uses active player's `emoji + nickname`.
4. **Sea Battle ([SeaBattleContainer.tsx](file:///c:/Menza/Web%20Game/frontend/src/components/games/sea-battle/SeaBattleContainer.tsx)):**
   - Props: add `players?: Player[]`.
   - Resolve opponent (`players.find(p => p.id !== myId)`): enemy grid title shows `🎯 ${formatPlayerLabel(opponent, 'Lawan')}` plus `⚡ Reconnect...` badge when `opponent?.disconnected`.

### 4.5 Lobby Copy PIN & Link Actions (`frontend/src/components/room/CopyRoomActions.tsx`)

- Extracted focused component rendered in `RoomPage`'s lobby room header:
  - Clickable PIN button: displays `pin` in monospace primary bold; clicking copies `pin` via `copyTextToClipboard(pin)` and switches badge text to `✅ PIN Tersalin!` for 2s.
  - Pill button `📋 Salin Link`: clicking copies `window.location.href` and switches text to `✅ Link Tersalin!` for 2s.
  - Cleans up its timer ref on unmount.

---

## 5. Error Handling & Edge Cases

- **Rematch (`game:started`):** `RoomPage` clears `syncTurnMeta` to `null` and remounts `TurnStatusBar` via `key={gameSession}` so no stale timer or toast leaks across matches.
- **Reconnect (`room:sync`):** `useRoom.syncRoom` passes `(state, turnMeta)` (backward-compatible object or params) so `RoomPage` hydrates `syncTurnMeta` with exact `{ turnPlayerId, turnRemainingMs, turnDurationMs }`.
- **Host Exit During Config:** `isHost` derives directly from `players.find(p => p.id === myId)?.isHost ?? false`; when server promotes a new host and emits `player:update`, the new host's waiting card immediately switches to the config form.
- **Missing `players` prop (standalone rendering):** All containers treat `players` as optional (`players = []`) and fall back gracefully to existing generic labels.
- **Non-HTTPS Clipboard:** `copyTextToClipboard` catches all errors and falls back to `document.execCommand('copy')`.

---

## 6. Verification & Testing Plan

- **Server (`cd server && npm test && npx tsc --noEmit`):**
  - Unit tests for `isTurnTimeoutActive` & `getTurnTimerMeta` across all 4 games and phases.
  - Integration tests verifying `room:sync` returns `turnRemainingMs`/`turnDurationMs` (non-null for playing SL/MS/SB, `null` for Hangman/config/setup), `launchGame` attaches timer metadata for Snakes & Ladders, and Minesweeper `tantangan` chain `revealResult` refreshes `turnRemainingMs`.
- **Frontend (`cd frontend && npx tsc --noEmit && npm run lint && ..\server\node_modules\.bin\tsx --test src/__tests__/*.test.ts && npm run build`):**
  - Unit tests for `turnUtils.ts` (`resolveTurnPlayerId` across all 4 games/phases, `getCountdownDisplay` urgency thresholds, `formatPlayerLabel`, `formatTimeoutMessage`).
  - Unit tests for `clipboard.ts` (Clipboard API success + textarea fallback + safe failure).
