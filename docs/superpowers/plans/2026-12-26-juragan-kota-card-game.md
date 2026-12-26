# Fase 3 — 🏙️ Juragan Kota Original Card Game Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build GameVille's 5th original multiplayer game (**🏙️ Juragan Kota**, 2–4 players) — an 80-card Indonesian district set-collection & interactive action card game with `PendingAction` + *Tolak Mentah!* counter chains, per-player & spectator anti-cheat projections, reactive Bot AI, and a responsive click-to-act card table UI.

**Architecture:** Modularize the server engine in `server/src/games/juragan-kota/` (`deck.ts`, `rules.ts`, `view.ts`, `index.ts`) extending `BaseGame`, plugged cleanly into existing `PER_PLAYER_GAMES`, `stateForClient`, `stateForSpectator`, `processTimeouts`, and `BotRunner` (with a small reactive extension in `findActionableBotId` for `actionPending` responses). Build clean, focused React/Tailwind/Framer Motion components under `frontend/src/components/games/juragan-kota/` lazy-loaded by `RoomPage`.

**Tech Stack:** TypeScript, Express + Socket.IO 4, Vitest (server), Next.js 14 App Router + React 18 + Tailwind CSS + Framer Motion + `node:test` via `tsx --test` (frontend).

**Spec:** [docs/superpowers/specs/2026-12-26-juragan-kota-card-game-design.md](../specs/2026-12-26-juragan-kota-card-game-design.md)

## Global Constraints

- 100% original GameVille naming/theme (**Juragan Kota**, 8 Nusantara districts: `kopi`, `pasar`, `hiburan`, `kuliner`, `pelabuhan`, `wisata`, `teknologi`, `bisnis`); zero copied code or Hasbro trademarks.
- Deck is **exact 80 cards**: 18 money + 22 property + 8 wildcard (6 dual + 2 rainbow) + 10 rent (8 dual + 2 wild) + 22 actions (5 `draw2`, 2 `doubleRent`, 3 `traktir`, 3 `tagih`, 3 `sita`, 2 `tukar`, 1 `ambilAlih`, 3 `tolak`).
- Anti-cheat by construction: `juraganKotaPlayerView(state, forPlayerId)` strips `deck` (`deckCount`) and strips every opponent's `hand` (`handCount` only); `juraganKotaSpectatorView(state)` strips `deck` and ALL players' `hand`s; `juraganKotaBot` only accepts `JuraganKotaView`.
- Win condition: first player with `>= 3` complete district sets of **distinct colors**.
- Turn rules: auto-draw 2 cards at turn start (5 if hand empty), auto-reshuffle discard pile if deck empties, max 3 plays/turn (`jk:moveWildcard` is free), hand limit 7 at turn end (`discard` phase).
- `pass` action remains server-synthetic only (for 90s timeout & bot fallback); clients use `jk:endTurn`, `jk:respondAccept`, `jk:respondPay`, `jk:respondTolak`, `jk:discard`.
- Keep dependency graph acyclic: `botRunner.ts` must NOT import `gameService.ts`; `juragan-kota/*` must NOT import `rooms.ts` or `gameService.ts`.
- Windows PowerShell 5.1 shell: use `;` instead of `&&`, check `$LASTEXITCODE`.
- All existing 167 server tests and 23 frontend tests must continue passing.

---

### Task 1: Shared Types, 80-Card Deck, Rules Helpers & Anti-Cheat Projections

**Files:**
- Modify: `shared/types.ts`
- Modify: `server/src/types.ts`
- Modify: `frontend/src/types/index.ts`
- Create: `server/src/games/juragan-kota/deck.ts`
- Create: `server/src/games/juragan-kota/rules.ts`
- Create: `server/src/games/juragan-kota/view.ts`
- Create: `server/src/__tests__/juragan-kota-deck.test.ts`

**Interfaces:**
- Produces:
  - `'juragan-kota'` in `GameType` and 9 `jk:*` actions in `GameAction` (`shared/types.ts`)
  - `DistrictColor`, `JuraganCardType`, `JuraganCard`, `DistrictSet`, `JuraganTolakChain`, `JuraganPendingAction`, `JuraganPlayerView`, `JuraganKotaView` (`shared/types.ts`)
  - `DISTRICT_SET_SIZE`, `DISTRICT_RENTS`, `ALL_DISTRICTS`, `createJuraganDeck()`, `shuffleCards()`, `drawCards()` (`deck.ts`)
  - `JuraganPlayerState`, `JuraganKotaState`, `isSetComplete`, `getSetRent`, `countCompleteDistinctSets`, `addPropertyCard`, `removeAssetCard`, `totalAssetValue`, `getActiveResponderId`, `selectAutoPaymentCardIds`, `findBestWildcardColor` (`rules.ts`)
  - `juraganKotaPlayerView(state, forPlayerId)` and `juraganKotaSpectatorView(state)` (`view.ts`)

- [ ] **Step 1: Write the failing test `server/src/__tests__/juragan-kota-deck.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { createJuraganDeck, DISTRICT_SET_SIZE, DISTRICT_RENTS, ALL_DISTRICTS, drawCards } from '../games/juragan-kota/deck';
import {
  isSetComplete,
  getSetRent,
  countCompleteDistinctSets,
  addPropertyCard,
  selectAutoPaymentCardIds,
  type JuraganKotaState,
  type JuraganPlayerState,
} from '../games/juragan-kota/rules';
import { juraganKotaPlayerView, juraganKotaSpectatorView } from '../games/juragan-kota/view';

describe('Juragan Kota deck & rules', () => {
  it('builds an exact 80-card original deck with exact category counts and unique ids', () => {
    const deck = createJuraganDeck();
    expect(deck).toHaveLength(80);
    expect(new Set(deck.map((c) => c.id)).size).toBe(80);

    const byType = (t: string) => deck.filter((c) => c.type === t).length;
    expect(byType('money')).toBe(18);
    expect(byType('property')).toBe(22);
    expect(byType('wildcard')).toBe(8);
    expect(byType('rentDual')).toBe(8);
    expect(byType('rentWild')).toBe(2);
    expect(byType('draw2')).toBe(5);
    expect(byType('doubleRent')).toBe(2);
    expect(byType('traktir')).toBe(3);
    expect(byType('tagih')).toBe(3);
    expect(byType('sita')).toBe(3);
    expect(byType('tukar')).toBe(2);
    expect(byType('ambilAlih')).toBe(1);
    expect(byType('tolak')).toBe(3);
    expect(ALL_DISTRICTS).toHaveLength(8);
  });

  it('auto-reshuffles discard pile when drawing past empty deck', () => {
    const deck = createJuraganDeck();
    const state = { deck: deck.slice(0, 1), discardPile: deck.slice(1, 5) };
    const drawn = drawCards(state, 3);
    expect(drawn).toHaveLength(3);
    expect(state.deck.length + state.discardPile.length).toBe(2);
  });

  it('computes complete sets, rent values, and requires 3 distinct complete district colors to win', () => {
    expect(DISTRICT_SET_SIZE.kopi).toBe(2);
    expect(DISTRICT_RENTS.bisnis).toEqual([3, 8]);

    const player: JuraganPlayerState = { id: 'p1', hand: [], bank: [], properties: [] };
    const makeProp = (id: string, color: 'kopi' | 'bisnis' | 'pasar') => ({
      id,
      type: 'property' as const,
      name: id,
      value: 1,
      colors: [color],
    });

    // Two complete 'kopi' sets still count as only 1 distinct complete color!
    addPropertyCard(player, makeProp('k1', 'kopi'), 'kopi');
    addPropertyCard(player, makeProp('k2', 'kopi'), 'kopi');
    addPropertyCard(player, makeProp('k3', 'kopi'), 'kopi');
    addPropertyCard(player, makeProp('k4', 'kopi'), 'kopi');
    expect(player.properties).toHaveLength(2);
    expect(isSetComplete(player.properties[0]!)).toBe(true);
    expect(getSetRent(player.properties[0]!)).toBe(2);
    expect(countCompleteDistinctSets(player)).toBe(1);

    addPropertyCard(player, makeProp('b1', 'bisnis'), 'bisnis');
    addPropertyCard(player, makeProp('b2', 'bisnis'), 'bisnis');
    addPropertyCard(player, makeProp('pa1', 'pasar'), 'pasar');
    addPropertyCard(player, makeProp('pa2', 'pasar'), 'pasar');
    addPropertyCard(player, makeProp('pa3', 'pasar'), 'pasar');
    expect(countCompleteDistinctSets(player)).toBe(3);
  });

  it('selects bank cards before incomplete properties before complete sets for auto payment', () => {
    const player: JuraganPlayerState = {
      id: 'p1',
      hand: [],
      bank: [{ id: 'm1', type: 'money', name: '1M', value: 1 }],
      properties: [
        { color: 'bisnis', cards: [{ id: 'b1', type: 'property', name: 'B1', value: 4, colors: ['bisnis'] }, { id: 'b2', type: 'property', name: 'B2', value: 4, colors: ['bisnis'] }] },
        { color: 'kopi', cards: [{ id: 'k1', type: 'property', name: 'K1', value: 1, colors: ['kopi'] }] },
      ],
    };
    expect(selectAutoPaymentCardIds(player, 2)).toEqual(['m1', 'k1']);
  });

  it('strictly hides deck and opponent hands in playerView, and hides ALL hands in spectatorView', () => {
    const deck = createJuraganDeck();
    const state: JuraganKotaState = {
      players: [
        { id: 'p1', hand: [deck[0]!, deck[1]!], bank: [deck[2]!], properties: [] },
        { id: 'p2', hand: [deck[3]!, deck[4]!], bank: [], properties: [] },
      ],
      deck: deck.slice(5),
      discardPile: [],
      currentTurn: 0,
      cardsPlayed: 0,
      phase: 'play',
      rentMultiplier: 1,
      pendingAction: null,
      winner: null,
      lastLog: 'Permainan dimulai',
    };

    const p1View = juraganKotaPlayerView(state, 'p1');
    expect((p1View as unknown as { deck?: unknown }).deck).toBeUndefined();
    expect(p1View.deckCount).toBe(75);
    expect(p1View.players[0]!.hand).toHaveLength(2);
    expect(p1View.players[1]!.hand).toBeUndefined();
    expect(p1View.players[1]!.handCount).toBe(2);

    const specView = juraganKotaSpectatorView(state);
    expect((specView as unknown as { deck?: unknown }).deck).toBeUndefined();
    expect(specView.players[0]!.hand).toBeUndefined();
    expect(specView.players[1]!.hand).toBeUndefined();
    expect(specView.players[0]!.handCount).toBe(2);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/juragan-kota-deck.test.ts`
Expected: FAIL (modules missing).

- [ ] **Step 3: Update `shared/types.ts`, `server/src/types.ts`, and `frontend/src/types/index.ts`**

Add `'juragan-kota'` to `GameType`, add the 9 `jk:*` variants to `GameAction`, and export `DistrictColor`, `JuraganCardType`, `JuraganCard`, `DistrictSet`, `JuraganTolakChain`, `JuraganPendingAction`, `JuraganPlayerView`, and `JuraganKotaView` (re-exporting in `server/src/types.ts` and `frontend/src/types/index.ts`).

- [ ] **Step 4: Implement `deck.ts`, `rules.ts`, and `view.ts`**

Implement the exact 80-card deck, rent/set constants, pure rule helpers (including `findBestWildcardColor` preferring an incomplete set of one of the card's valid colors, `addPropertyCard` splitting into a fresh `DistrictSet` when an existing set of that color is already complete, `removeAssetCard` cleaning up empty sets, `getActiveResponderId` returning `tolakChain.responderId` or first unresponded target), and strict anti-cheat `juraganKotaPlayerView` (throwing on unauthorized `forPlayerId` when `!winner`, matching `seaBattleView`) + `juraganKotaSpectatorView`.

- [ ] **Step 5: Run tests & typecheck**

Run: `cd server ; npx tsc --noEmit ; npx vitest run src/__tests__/juragan-kota-deck.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add shared/types.ts server/src/types.ts frontend/src/types/index.ts server/src/games/juragan-kota/deck.ts server/src/games/juragan-kota/rules.ts server/src/games/juragan-kota/view.ts server/src/__tests__/juragan-kota-deck.test.ts
git commit -m "feat(juragan-kota): add shared types, 80-card deck, rules, and anti-cheat views"
```

---

### Task 2: `JuraganKotaEngine` State Machine

**Files:**
- Create: `server/src/games/juragan-kota/index.ts`
- Create: `server/src/__tests__/juragan-kota.test.ts`

**Interfaces:**
- Consumes: `BaseGame`, `GameEvent` (`../base`); `createJuraganDeck`, `shuffleCards`, `drawCards`, `DISTRICT_RENTS` (`./deck`); all helpers from `./rules`
- Produces:
  - `JuraganKotaEngine extends BaseGame` (`gameType = 'juragan-kota'`)

- [ ] **Step 1: Write comprehensive failing tests in `server/src/__tests__/juragan-kota.test.ts`**

Test:
1. Initial deal (5 cards each + 2 opening draw for player 0 = 7 cards for P0, 5 for P1; empty-hand draw 5 on next turn).
2. `jk:playBank` (accepts money/action/rent; rejects property/wildcard) and `jk:playProperty` + `jk:moveWildcard` (free, does not increment `cardsPlayed`, rejects invalid colors).
3. Max 3 plays/turn (`cardsPlayed === 3` auto-advances to next turn or `'discard'` if `hand.length > 7` once `pendingAction === null`).
4. `draw2` (draws 2 cards) and `doubleRent` + `rentDual`/`rentWild` (doubles rent 2×, resets multiplier after rent or turn end).
5. `traktir` (all opponents owe 2M), `tagih` (1 target owes 5M), payment with bank + properties (property moves to recipient's `properties`, money/action moves to recipient's `bank`, empty-asset `cardIds: []` succeeds, underpayment when assets remain rejected).
6. `sita` (steals incomplete property, rejects complete set), `tukar` (swaps incomplete properties), `ambilAlih` (steals entire complete set, rejects incomplete set).
7. ***Tolak Mentah!* chain:** `depth: 1` accepted cancels effect; `depth: 2` accepted executes effect (for payment, clears `tolakChain` so target still pays; for steal/ambilAlih, executes transfer immediately!); `depth: 3` accepted cancels again.
8. Win condition: winning immediately upon reaching 3 distinct complete sets via play, payment, steal, or wildcard move.
9. `jk:discard` when `hand.length > 7` -> advances turn cleanly.
10. Server-synthetic `'pass'` timeout in both `'actionPending'` (auto-pays or auto-accepts for waiting responder) and `'play'`/`'discard'` (auto-discards excess & advances turn).
11. `removePlayer`: forfeits on ≤1 survivor; clears/advances `pendingAction` cleanly if source or target leaves.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/juragan-kota.test.ts`
Expected: FAIL (`index.ts` missing).

- [ ] **Step 3: Implement `server/src/games/juragan-kota/index.ts`**

Implement `JuraganKotaEngine extends BaseGame` handling all 9 `jk:*` actions, server-synthetic `'pass'`, and `removePlayer`. Emit `{ type: 'jkUpdate', data: { log: state.lastLog } }` on state transitions, `{ type: 'turnChange', data: { nextPlayerId } }` whenever turn/waiting responder changes, and `{ type: 'gameOver', data: { winnerId } }` on win!
*Important detail:* When `jk:playAction` triggers an action with `pendingAction`, emit `jkUpdate` + `turnChange` pointing to `getActiveResponderId(state)` so `TurnStatusBar` and `BotRunner` immediately reflect who must respond; when `pendingAction` finishes, if `cardsPlayed >= 3` auto-end/enter `discard`, else return turn highlight to `players[currentTurn].id`!

- [ ] **Step 4: Run tests & typecheck**

Run: `cd server ; npx tsc --noEmit ; npx vitest run src/__tests__/juragan-kota.test.ts src/__tests__/juragan-kota-deck.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add server/src/games/juragan-kota/index.ts server/src/__tests__/juragan-kota.test.ts
git commit -m "feat(juragan-kota): implement JuraganKotaEngine state machine and full rule tests"
```

---

### Task 3: Server Wiring, Reactive `BotRunner` & `juraganKotaBot` AI

**Files:**
- Modify: `server/src/games/base.ts`
- Modify: `server/src/broadcaster.ts`
- Modify: `server/src/gameService.ts`
- Modify: `server/src/socketHandlers.ts`
- Modify: `server/src/bots/botRunner.ts`
- Create: `server/src/bots/strategies/juraganKotaBot.ts`
- Modify: `server/src/bots/index.ts`
- Modify: `server/src/__tests__/composition.test.ts`
- Create: `server/src/__tests__/juragan-kota-bot.test.ts`

**Interfaces:**
- Consumes: `JuraganKotaEngine`, `juraganKotaPlayerView`, `juraganKotaSpectatorView`, `getActiveResponderId` from `server/src/games/juragan-kota/`
- Produces:
  - `'juragan-kota'` wired end-to-end across server, anti-cheat `PER_PLAYER_GAMES`, `BotRunner`, and `juraganKotaBot`

- [ ] **Step 1: Write failing tests in `server/src/__tests__/juragan-kota-bot.test.ts` and update `composition.test.ts`**

1. Update `server/src/__tests__/composition.test.ts` to include `'juragan-kota'` in `expected` and add `validateGameComposition('juragan-kota', 2..5)` assertions.
2. Create `server/src/__tests__/juragan-kota-bot.test.ts` testing:
   - Pure `juraganKotaBot` decisions on `JuraganKotaView`: playing property/wildcard, playing `draw2`, combo `doubleRent` + `rentDual`, banking excess money, discarding lowest-value cards in `'discard'` phase, paying bank-first on `actionPending` rent, using `jk:respondTolak` on `ambilAlih`, and countering/accepting in `tolakChain`.
   - Full Socket.IO integration (delay `0ms`): human + bot start `'juragan-kota'`, human plays `tagih` (5M) → bot automatically responds via `BotRunner` (`jk:respondPay` or `jk:respondTolak`) without human blocking; human ends turn → bot plays its full turn and returns turn to human; public spectator watches live and receives zero `hand` arrays (`players.every(p => p.hand === undefined)`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server ; npx vitest run src/__tests__/juragan-kota-bot.test.ts src/__tests__/composition.test.ts`
Expected: FAIL.

- [ ] **Step 3: Wire `'juragan-kota'` into `base.ts`, `broadcaster.ts`, `gameService.ts`, `socketHandlers.ts`, `botRunner.ts`, `juraganKotaBot.ts`, and `bots/index.ts`**

1. `server/src/games/base.ts`: add `'juragan-kota': { min: 2, max: 4 }` to `GAME_PLAYER_REQUIREMENTS` and `'jkUpdate'` to `GameEventType`.
2. `server/src/broadcaster.ts`: handle `case 'jkUpdate':` calling `broadcastGameState(...)` and emitting `game:action { type: 'jkUpdate', ...event.data, ...(timerMeta ?? {}) }` to `audience`.
3. `server/src/gameService.ts`:
   - Add `'juragan-kota': new JuraganKotaEngine()` to `engines`.
   - Add `'juragan-kota'` to `PER_PLAYER_GAMES`.
   - Handle `'juragan-kota'` in `stateForClient` (`juraganKotaPlayerView`), `stateForSpectator` (`juraganKotaSpectatorView`), `computeNextTurnId` (returns `getActiveResponderId(state)` if `phase === 'actionPending'`, else `state.players[state.currentTurn]?.id ?? null`), `isTurnTimeoutActive` (`true` while `winner == null`), `renameEnginePlayerId` (renames in `players[].id`, `pendingAction.sourcePlayerId`, `targetPlayerIds`, `respondedPlayerIds`, `tolakChain`), and `syntheticActionFor` (`'pass'`).
4. `server/src/socketHandlers.ts`: add `'juragan-kota'` to `GAME_TYPES`.
5. `server/src/bots/botRunner.ts`:
   - In `findActionableBotId`: when `instance.gameType === 'juragan-kota'`, `computeNextTurnId(instance)` ALREADY returns the waiting responder during `phase === 'actionPending'` and the turn owner during `'play'`/`'discard'`! So `findActionableBotId` automatically picks up reactive bot responses cleanly with ZERO special-case duplication — verify and add a clear comment documenting this!
   - In `fallbackActionFor`: add `if (instance.gameType === 'juragan-kota') return { type: 'pass' };`.
6. Create `server/src/bots/strategies/juraganKotaBot.ts` (pure function consuming ONLY `JuraganKotaView`) and register it in `server/src/bots/index.ts`.

- [ ] **Step 4: Run server typecheck, build & full test suite**

Run: `cd server ; npx tsc --noEmit ; npm run build ; npm test`
Expected: PASS (all existing 167 tests + all new Juragan Kota deck/engine/bot tests green).

- [ ] **Step 5: Commit**

```powershell
git add server/src/games/base.ts server/src/broadcaster.ts server/src/gameService.ts server/src/socketHandlers.ts server/src/bots/botRunner.ts server/src/bots/strategies/juraganKotaBot.ts server/src/bots/index.ts server/src/__tests__/composition.test.ts server/src/__tests__/juragan-kota-bot.test.ts
git commit -m "feat(juragan-kota): wire server engine, anti-cheat projection, and reactive Bot AI"
```

---

### Task 4: Frontend `cardMeta`, Turn/Lobby Utils, `GameCard` & `PlayerTablePanel`

**Files:**
- Modify: `frontend/src/lib/turnUtils.ts`
- Modify: `frontend/src/lib/publicRoomUtils.ts`
- Create: `frontend/src/components/games/juragan-kota/cardMeta.ts`
- Create: `frontend/src/components/games/juragan-kota/GameCard.tsx`
- Create: `frontend/src/components/games/juragan-kota/PlayerTablePanel.tsx`
- Create: `frontend/src/__tests__/juragan-kota-ui.test.ts`

**Interfaces:**
- Consumes: `DistrictColor`, `JuraganCard`, `DistrictSet`, `JuraganPlayerView`, `JuraganKotaView`, `Player` (`@/types`)
- Produces:
  - `resolveTurnPlayerId` support for `'juragan-kota'` (`play`, `discard`, `actionPending`) in `turnUtils.ts`
  - `formatGameName('juragan-kota')` → `'🏙️ Juragan Kota'` in `publicRoomUtils.ts`
  - `DISTRICT_META`, `CARD_ACTION_META`, `isDistrictComplete`, `calcDistrictRent`, `countCompleteSets`, `getCardPlayModes`, `getWaitingResponderId` in `cardMeta.ts`
  - `GameCard` and `PlayerTablePanel` components

- [ ] **Step 1: Write the failing test `frontend/src/__tests__/juragan-kota-ui.test.ts`**

```ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTurnPlayerId } from '../lib/turnUtils';
import { formatGameName } from '../lib/publicRoomUtils';
import { getMaxPlayersForGame } from '../lib/botUtils';
import {
  DISTRICT_META,
  isDistrictComplete,
  calcDistrictRent,
  getCardPlayModes,
  getWaitingResponderId,
} from '../components/games/juragan-kota/cardMeta';
import type { JuraganKotaView } from '../types';

const makeView = (overrides: Partial<JuraganKotaView> = {}): JuraganKotaView => ({
  players: [
    { id: 'p1', handCount: 2, hand: [], bank: [], properties: [] },
    { id: 'p2', handCount: 2, bank: [], properties: [] },
  ],
  deckCount: 50,
  discardCount: 0,
  discardTop: null,
  currentTurn: 0,
  cardsPlayed: 0,
  phase: 'play',
  rentMultiplier: 1,
  pendingAction: null,
  winner: null,
  lastLog: '',
  ...overrides,
});

describe('Juragan Kota frontend helpers', () => {
  it('formats game name and max players for juragan-kota', () => {
    assert.equal(formatGameName('juragan-kota'), '🏙️ Juragan Kota');
    assert.equal(getMaxPlayersForGame('juragan-kota'), 4);
    assert.equal(Object.keys(DISTRICT_META).length, 8);
  });

  it('resolves turn player id for play, discard, actionPending, and tolakChain', () => {
    assert.equal(resolveTurnPlayerId('juragan-kota', makeView({ currentTurn: 1 })), 'p2');
    const pendingPay = makeView({
      phase: 'actionPending',
      pendingAction: {
        kind: 'tagih',
        sourcePlayerId: 'p1',
        targetPlayerIds: ['p2'],
        respondedPlayerIds: [],
        amount: 5,
      },
    });
    assert.equal(getWaitingResponderId(pendingPay), 'p2');
    assert.equal(resolveTurnPlayerId('juragan-kota', pendingPay), 'p2');

    const chainView = makeView({
      phase: 'actionPending',
      pendingAction: {
        kind: 'sita',
        sourcePlayerId: 'p1',
        targetPlayerIds: ['p2'],
        respondedPlayerIds: [],
        tolakChain: { initiatorTargetId: 'p2', responderId: 'p1', depth: 1 },
      },
    });
    assert.equal(resolveTurnPlayerId('juragan-kota', chainView), 'p1');
    assert.equal(resolveTurnPlayerId('juragan-kota', makeView({ winner: 'p1' })), null);
  });

  it('computes district rent, completion, and available card play modes', () => {
    const kopiFull = {
      color: 'kopi' as const,
      cards: [
        { id: 'k1', type: 'property' as const, name: 'Kedai Kopi', value: 1, colors: ['kopi' as const] },
        { id: 'k2', type: 'property' as const, name: 'Warung Pojok', value: 1, colors: ['kopi' as const] },
      ],
    };
    assert.equal(isDistrictComplete(kopiFull), true);
    assert.equal(calcDistrictRent(kopiFull), 2);

    assert.deepEqual(
      getCardPlayModes({ id: 'm1', type: 'money', name: '2M', value: 2 }),
      { canBank: true, canProperty: false, canAction: false },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'w1', type: 'wildcard', name: 'Distrik Pelangi', value: 0, colors: ['kopi', 'bisnis'] }),
      { canBank: false, canProperty: true, canAction: false },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'a1', type: 'tagih', name: 'Tagih Utang', value: 3 }),
      { canBank: true, canProperty: false, canAction: true },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 't1', type: 'tolak', name: 'Tolak Mentah!', value: 4 }),
      { canBank: true, canProperty: false, canAction: false },
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend ; ..\server\node_modules\.bin\tsx --test src/__tests__/juragan-kota-ui.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `turnUtils.ts` & `publicRoomUtils.ts` and create `cardMeta.ts`, `GameCard.tsx`, `PlayerTablePanel.tsx`**

1. `frontend/src/lib/publicRoomUtils.ts`: add `case 'juragan-kota': return '🏙️ Juragan Kota';`.
2. `frontend/src/lib/turnUtils.ts`: add `case 'juragan-kota':` resolving `tolakChain.responderId` → first unresponded `targetPlayerIds` during `actionPending`, else `players[currentTurn]?.id ?? null`.
3. Create `cardMeta.ts`, `GameCard.tsx` (crisp pastel-friendly playing card with single/dual/rainbow color band, `XM` coin badge, emoji icon, card title, Framer Motion lift, compact/normal sizes), and `PlayerTablePanel.tsx` (avatar, nickname, `BOT` badge, active turn glow, bank total, `⭐ X/3` distinct complete sets, `🃏 X` hand count, district set stacks with `LENGKAP ★`, and wildcard color switcher button when it's your own turn).

- [ ] **Step 4: Run frontend tests & typecheck**

Run: `cd frontend ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts src/__tests__/public-spectate-ui.test.ts src/__tests__/juragan-kota-ui.test.ts ; npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add frontend/src/lib/turnUtils.ts frontend/src/lib/publicRoomUtils.ts frontend/src/components/games/juragan-kota/cardMeta.ts frontend/src/components/games/juragan-kota/GameCard.tsx frontend/src/components/games/juragan-kota/PlayerTablePanel.tsx frontend/src/__tests__/juragan-kota-ui.test.ts
git commit -m "feat(juragan-kota): add frontend card metadata, turn helpers, GameCard, and PlayerTablePanel"
```

---

### Task 5: Frontend Interactive Modals, `JuraganKotaContainer` & `RoomPage` Integration

**Files:**
- Create: `frontend/src/components/games/juragan-kota/ActionModal.tsx`
- Create: `frontend/src/components/games/juragan-kota/ResponseModal.tsx`
- Create: `frontend/src/components/games/juragan-kota/DiscardModal.tsx`
- Create: `frontend/src/components/games/juragan-kota/JuraganKotaContainer.tsx`
- Modify: `frontend/src/app/room/[pin]/page.tsx`

**Interfaces:**
- Consumes: `cardMeta.ts`, `GameCard.tsx`, `PlayerTablePanel.tsx`, `JuraganKotaView`, `GameAction`, `Player`, `Socket`
- Produces: Complete playable & spectatable **🏙️ Juragan Kota** game experience registered in GameVille Lobby & `RoomPage`

- [ ] **Step 1: Create `ActionModal.tsx`, `ResponseModal.tsx`, and `DiscardModal.tsx`**

1. **`ActionModal.tsx`:** Shown when the active player clicks a card in their hand during `phase === 'play'` and `cardsPlayed < 3`:
   - **💰 Simpan ke Bank (+XM)** when `canBank`.
   - **🏘️ Pasang Distrik** when `canProperty` (direct for single-color `property`; clickable color pills for `wildcard`).
   - **⚡ Pakai Aksi** when `canAction`:
     - `draw2`, `doubleRent`, `traktir`: 1-click confirm.
     - `tagih`: select target opponent.
     - `rentDual`: select one of the card's 2 colors that the player actually owns on table (shows calculated rent including `rentMultiplier`).
     - `rentWild`: select any district color the player owns + target opponent (shows calculated rent).
     - `sita`: select opponent + one of their incomplete-set property cards.
     - `tukar`: select one of your incomplete-set property cards + opponent + one of their incomplete-set property cards.
     - `ambilAlih`: select opponent + one of their complete district sets.
   - Disables invalid options with clear Indonesian reason hints (e.g. `"Belum ada properti di distrik ini"` / `"Belum ada set lengkap lawan"`).
2. **`ResponseModal.tsx`:** Shown automatically when `phase === 'actionPending'` and `getWaitingResponderId(view) === myId`:
   - Shows clear action banner (who attacked/charged you and why).
   - For `tolakChain`: shows depth context (`🛡️ Tolak Mentah! dibalas` / `Lawan menolak aksimu!`), button **✅ Terima** (`jk:respondAccept`), and **⚔️ Balas Tolak Mentah!** (`jk:respondTolak`) if `myPlayer.hand` has a `tolak` card.
   - For payment (`rent`/`tagih`/`traktir`): clickable selection of cards from own `bank` + `properties`, live progress `Terpilih: XM / YM`, button **💸 Bayar** (enabled when `selectedTotal >= amount` OR all assets selected, including `Bayar Kosong (0M)` when no assets on table), plus **🛡️ Tolak Mentah!** if held.
   - For asset steal/swap/takeover (`sita`/`tukar`/`ambilAlih`): button **✅ Terima** (`jk:respondAccept`) + **🛡️ Tolak Mentah!** (`jk:respondTolak`) if held.
3. **`DiscardModal.tsx`:** Shown when `phase === 'discard'` and it's `myId`'s turn: displays how many cards must be discarded (`hand.length - 7`), lets player toggle cards from hand, and emits `jk:discard`.

- [ ] **Step 2: Create `JuraganKotaContainer.tsx` and wire `frontend/src/app/room/[pin]/page.tsx`**

1. **`JuraganKotaContainer.tsx`:**
   - Props: `{ socket, state, myId, players, isSpectator?: boolean }`.
   - Listens to `socket.on('game:state', ...)` using named handler cleanup (`socket.off`).
   - Top status bar: Dek (`🃏 {view.deckCount}`), Buangan (`{discardTop ? discardTop.name : 'Kosong'}`), `lastLog` pill, `Aksi {cardsPlayed}/3`, `🔥 Sewa {rentMultiplier}×` badge when `> 1`, and button **⏭️ Akhiri Giliran** (disabled if not my turn, `phase !== 'play'`, or `isSpectator`).
   - Renders opponent `PlayerTablePanel` grid + own `PlayerTablePanel` + interactive card hand at bottom (when `!isSpectator`), OR symmetric grid of all players with zero hand cards when `isSpectator`.
   - Wires `ActionModal`, `ResponseModal`, `DiscardModal`, and inline wildcard color move picker (`jk:moveWildcard`) when clicking a wildcard on own table during own `'play'` phase.
2. **`frontend/src/app/room/[pin]/page.tsx`:**
   - Lazy-load `JuraganKotaContainer = dynamic(() => import('@/components/games/juragan-kota/JuraganKotaContainer'))`.
   - Add `case 'juragan-kota':` in `renderGame()` passing `isSpectator={isSpectator}`.
   - Add `'juragan-kota'` to the Lobby game selector array (`['snakes-ladders', 'hangman', 'sea-battle', 'minesweeper', 'juragan-kota']`) with label `🏙️ Juragan Kota` and subtitle `2-4 pemain · Kartu Properti & Aksi · 3 Set Lengkap Menang`.

- [ ] **Step 3: Run full cross-package verification**

Run server checks:
```powershell
cd server ; npx tsc --noEmit ; npm run build ; npm test
```
Run frontend checks:
```powershell
cd frontend ; npx tsc --noEmit ; npm run lint ; ..\server\node_modules\.bin\tsx --test src/__tests__/frontend-core.test.ts src/__tests__/ux-visibility.test.ts src/__tests__/bot-ui.test.ts src/__tests__/public-spectate-ui.test.ts src/__tests__/juragan-kota-ui.test.ts
```
Expected: All typechecks, lint (0 warnings/errors), server tests, and frontend tests pass with exit 0.

- [ ] **Step 4: Commit**

```powershell
git add frontend/src/components/games/juragan-kota/ActionModal.tsx frontend/src/components/games/juragan-kota/ResponseModal.tsx frontend/src/components/games/juragan-kota/DiscardModal.tsx frontend/src/components/games/juragan-kota/JuraganKotaContainer.tsx "frontend/src/app/room/[pin]/page.tsx"
git commit -m "feat(juragan-kota): add interactive card table UI, modals, and RoomPage integration"
```
