import { GameInstance, BaseGame } from './games/base';
import { SnakesLaddersEngine } from './games/snakes-ladders';
import { HangmanEngine, toHangmanView } from './games/hangman';
import type { HangmanExtendedState } from './games/hangman';
import { SeaBattleEngine, seaBattleView, seaBattleSpectatorView } from './games/sea-battle';
import { MinesweeperEngine, toView } from './games/minesweeper';
import {
  JuraganKotaEngine,
  juraganKotaPlayerView,
  juraganKotaSpectatorView,
  getActiveResponderId,
  type JuraganKotaState,
} from './games/juragan-kota';
import {
  leaveRoom,
  getRoom,
  findByPlayer,
  listRooms,
  deleteRoom,
  markPendingExit,
  expirePendingExits,
  clearPendingExit,
  resetRoomForNewGame,
  EMPTY_ROOM_TTL_MS,
  getEmptyRoomSince,
} from './rooms';
import { broadcastGameOver, broadcastGameState, dispatchEngineEvents, type IOServer } from './broadcaster';
import { cancelBotTurn, cancelAllBotTurns, scheduleBotTurnIfNeeded } from './bots/botRunner';
import { spectatorChannel, clearRoomSpectators } from './spectators';
import type { GameType, TurnTimerMeta } from './types';

// === Domain layer (L2) ======================================================
// All game-instance lifecycle logic lives here; index.ts stays transport-only.
// Extracted from index.ts so the exit path (disconnect vs room:leave) is ONE
// code path instead of two divergent ones (H1 + H2).

export const GAMES = new Map<string, GameInstance>();

let publicRoomsNotifier: (() => void) | null = null;

export function setPublicRoomsNotifier(fn: (() => void) | null): void {
  publicRoomsNotifier = fn;
}

export function notifyPublicRoomsChanged(): void {
  publicRoomsNotifier?.();
}

// M-1: track sweeper intervals so we can clear them on graceful shutdown
// (SIGTERM / SIGINT) and on tsx-watch hot-reload. Without this, every reload
// stacks a fresh setInterval on top of the old one. .unref() alone keeps the
// process from hanging at exit; it does NOT stop stacking in long dev sessions.
let exitSweeperHandle: NodeJS.Timeout | null = null;
let timeoutSweeperHandle: NodeJS.Timeout | null = null;
let roomSweeperHandle: NodeJS.Timeout | null = null;
let rateBucketSweeperHandle: NodeJS.Timeout | null = null;

export const engines: Record<string, BaseGame> = {
  'snakes-ladders': new SnakesLaddersEngine(),
  'hangman': new HangmanEngine(),
  'sea-battle': new SeaBattleEngine(),
  'minesweeper': new MinesweeperEngine(),
  'juragan-kota': new JuraganKotaEngine(),
};

type IO = IOServer;

export function triggerBotTurn(io: IO, roomId: string): void {
  scheduleBotTurnIfNeeded(io, roomId, {
    games: GAMES,
    engines,
    stateForClient,
    stateForSpectator,
    isPerPlayerGame,
    computeNextTurnId,
    getTurnTimerMeta,
    evictDisconnectedPlayers,
    onPublicRoomsChanged: notifyPublicRoomsChanged,
  });
}

export function evictDisconnectedPlayers(io: IO, roomId: string): void {
  const room = getRoom(roomId);
  if (!room) return;
  const ghosts = room.players.filter((p) => p.disconnected).map((p) => p.id);
  if (ghosts.length === 0) return;
  for (const ghostId of ghosts) {
    clearPendingExit(ghostId);
    leaveRoom(ghostId);
  }
  const updated = getRoom(roomId);
  io.to(roomId).to(spectatorChannel(roomId)).emit('player:update', updated?.players ?? []);
}

// === Anti-cheat projection ==================================================
// Every game:state emit goes through these projections:
//   - minesweeper clients never receive the raw grid (hasBomb leaks)
//   - hangman clients never receive the secret word until game over
//   - per-player games (e.g. sea-battle) give each player their own view while
//     spectators receive a stripped neutral view (stateForSpectator)
export const PER_PLAYER_GAMES: ReadonlySet<GameType> = new Set(['sea-battle', 'juragan-kota']);

export function isPerPlayerGame(gameType: string): boolean {
  return PER_PLAYER_GAMES.has(gameType as GameType);
}

export function stateForClient(gameType: string, state: unknown, forPlayerId?: string): unknown {
  if (gameType === 'minesweeper') return toView(state as Parameters<typeof toView>[0]);
  if (gameType === 'hangman') return toHangmanView(state as HangmanExtendedState);
  if (gameType === 'sea-battle') return seaBattleView(state as Parameters<typeof seaBattleView>[0], forPlayerId);
  if (gameType === 'juragan-kota') return juraganKotaPlayerView(state as JuraganKotaState, forPlayerId);
  return state;
}

export function stateForSpectator(gameType: string, state: unknown): unknown {
  if (gameType === 'sea-battle') return seaBattleSpectatorView(state as Parameters<typeof seaBattleSpectatorView>[0]);
  if (gameType === 'juragan-kota') return juraganKotaSpectatorView(state as JuraganKotaState);
  if (gameType === 'minesweeper') return toView(state as Parameters<typeof toView>[0]);
  if (gameType === 'hangman') return toHangmanView(state as HangmanExtendedState);
  return state;
}

export function endRoomSpectators(io: IO, roomId: string, reason: string): void {
  const channel = spectatorChannel(roomId);
  const socketIds = clearRoomSpectators(roomId);
  if (socketIds.length === 0) return;
  io.to(channel).emit('spectate:ended', { reason });
  io.to(roomId).emit('spectator:count', 0);
  for (const sid of socketIds) {
    io.sockets?.sockets?.get(sid)?.leave(channel);
  }
}

// === Turn resolution ========================================================
// Snakes/hangman/minesweeper track the turn differently (players array with a
// currentTurn index vs. playerOrder). Centralize that lookup — it was duplicated
// in the disconnect handler and each engine's action flow.
export function computeNextTurnId(instance: GameInstance): string | null {
  if (instance.gameType === 'juragan-kota') {
    const jk = instance.state as JuraganKotaState;
    if (jk.winner != null || jk.phase === 'finished') return null;
    if (jk.phase === 'actionPending' && jk.pendingAction) {
      return getActiveResponderId(jk.pendingAction);
    }
    return jk.players[jk.currentTurn]?.id ?? null;
  }
  const s = instance.state as {
    currentTurn?: number | string;
    players?: { id: string }[];
  };
  // sea-battle stores the current player's id in state.currentTurn (string)
  if (typeof s.currentTurn === 'string') return s.currentTurn;
  if (s.players && typeof s.currentTurn === 'number') {
    return s.players[s.currentTurn]?.id ?? null;
  }
  const order = instance.playerOrder;
  const idx = typeof s.currentTurn === 'number' ? s.currentTurn : 0;
  return order[idx] ?? null;
}

// === Shared player-exit path (H1 + H2 + R1) ==================================
// Used by the socket 'disconnect' handler, the explicit 'room:leave' handler,
// and the R1 grace sweeper (processExpiredExits). Previously only disconnect
// pruned engine state, so leaving via the button mid-game stranded a ghost in
// the turn rotation (H2), and the last-leaver path returned no roomId so the
// GAMES entry leaked forever (H1).
//
// R1 (audit H-3): the function no longer takes the Socket — a grace-expired
// exit must run for a socket id whose Socket object is long gone. The C1
// `socket.data.exited` guard therefore moved up into the socketHandlers
// callers; this function is idempotent per call instead.
//
// Semantics preserved verbatim from the old disconnect handler:
//   - finished room → delete the game snapshot / reset to waiting (C5)
//   - mid-game      → engine.removePlayer (forfeit / solo-continuation per
//                     engine), then either game:over or refreshed state + turn
// NEW (R1): mid-game + NOT immediate + live GAMES entry → grace path: the seat
// stays (no splice, no host reassignment, no index churn) so a refreshed/blipped
// client can reclaim it via room:sync until GRACE_MS passes.
export function processPlayerExit(io: IO, socketId: string, opts: { immediate?: boolean } = {}): void {
  const immediate = opts.immediate === true;

  // R1 grace path — MUST run before leaveRoom: leaveRoom splices the player
  // and reassigns the host, which is exactly what the grace window postpones.
  // Only for genuine disconnects; an explicit room:leave stays immediate.
  // Waiting/finished rooms and game-less rooms fall through to the immediate
  // path exactly as before, so lobby disconnects behave unchanged.
  if (!immediate) {
    const room = findByPlayer(socketId);
    const player = room?.players.find((p) => p.id === socketId);
    if (room && player && room.state === 'playing' && GAMES.has(room.id)) {
      markPendingExit(socketId, room, player);
      if (!room.players.some((p) => !p.isBot && !p.disconnected)) {
        cancelBotTurn(room.id);
      }
      io.to(room.id).to(spectatorChannel(room.id)).emit('player:update', room.players);
      return;
    }
  }

  // Fully leaving now — any pending-exit record for this socket is obsolete.
  clearPendingExit(socketId);

  const result = leaveRoom(socketId);

  if (!result.roomId) return;

  const room = getRoom(result.roomId);

  // Membership change → always broadcast the fresh player list (single source
  // of truth; replaces the orphan player:left / conditional player:update).
  io.to(result.roomId).to(spectatorChannel(result.roomId)).emit('player:update', room?.players ?? []);

  // Room is gone (last leaver) → its game instance must go too (H1).
  if (!room) {
    cancelBotTurn(result.roomId);
    GAMES.delete(result.roomId);
    endRoomSpectators(io, result.roomId, 'Ruang telah ditutup');
    return;
  }

  if (result.newHost) {
    console.log(`[Room] ${result.roomId} new host: ${result.newHost.nickname}`);
  }

  // P1-2 + P1-4: check finished / emptied-finished state BEFORE GAMES.get so
  // spectators are ALWAYS released and finished rooms reset cleanly to lobby.
  if (room.state === 'finished' || result.wasFinishedEmptied || room.players.length === 0) {
    const reset = resetRoomForNewGame(result.roomId);
    cancelBotTurn(result.roomId);
    GAMES.delete(result.roomId);
    endRoomSpectators(io, result.roomId, 'Permainan kembali ke lobby');
    if (reset) {
      io.to(result.roomId).emit('player:update', reset.players);
      io.to(result.roomId).emit('room:state', reset);
    }
    return;
  }

  const game = GAMES.get(result.roomId);
  if (!game) return;

  // Mid-game exit (immediate path; grace expiry lands here too via
  // processExpiredExits): prune the leaver so turns never rotate to a ghost.
  finishImmediateMidGameExit(io, result.roomId, game, socketId);
}

// Tail of the immediate mid-game exit, extracted verbatim from the old
// handlePlayerExit (now processPlayerExit) so BOTH callers (live exit + R1
// grace expiry) replay the exact same engine/forfeit semantics without
// duplication.
function finishImmediateMidGameExit(io: IO, roomId: string, game: GameInstance, leaverId: string): void {
  const room = getRoom(roomId);
  const engine = engines[game.gameType];
  if (!room || !engine) return;
  const prevTurnId = computeNextTurnId(game);
  const outcome = engine.removePlayer(game.state, leaverId);
  game.playerOrder = outcome.playerOrder.length > 0
    ? outcome.playerOrder
    : game.playerOrder.filter((id) => id !== leaverId);

  if (outcome.gameOver) {
    const winnerState = game.state as { winner?: string | null };
    const wId = winnerState.winner ?? 'none';
    broadcastGameOver(
      io,
      game,
      wId,
      stateForClient,
      GAMES,
      (id) => {
        cancelBotTurn(id);
        evictDisconnectedPlayers(io, id);
        notifyPublicRoomsChanged();
      },
      {
        isPerPlayer: isPerPlayerGame(game.gameType),
        projectSpectatorState: stateForSpectator,
      },
    );
  } else {
    broadcastGameState(io, game, stateForClient, {
      isPerPlayer: isPerPlayerGame(game.gameType),
      projectSpectatorState: stateForSpectator,
    });
    const nextId = computeNextTurnId(game);
    if (nextId && nextId !== prevTurnId) {
      game.lastActionAt = Date.now();
    }
    if (nextId) {
      io.to(roomId).to(spectatorChannel(roomId)).emit('game:action', {
        type: 'turn',
        nextPlayerId: nextId,
        ...(getTurnTimerMeta(game) ?? {}),
      });
    }
    triggerBotTurn(io, roomId);
  }
}

// R1 (audit H-3): how long a mid-game-disconnected seat stays reclaimable
// before the sweeper forfeits it. 60s covers a page refresh plus a slow
// reconnect; turn starvation during the window is the accepted trade-off
// (turn timeouts are audit item M-5, tracked separately).
export const GRACE_MS = 60_000;

// Pure sweep logic, separated from the interval so tests can drive expiry with
// a synthetic clock (same pattern as sweepRooms). Each expired pending exit
// replays the immediate exit path for the OLD socket id: leaveRoom(oldId)
// splices the still-present record → engine.removePlayer → forfeit/game:over
// or state+turn refresh — exactly what a disconnect did pre-R1.
export function processExpiredExits(io: IO, now: number): void {
  const expiredList = expirePendingExits(now, GRACE_MS);
  for (const expired of expiredList) {
    processPlayerExit(io, expired.socketId, { immediate: true });
  }
  if (expiredList.length > 0) {
    notifyPublicRoomsChanged();
  }
}

export function startExitSweeper(io: IO): void {
  // M-1: stop the prior interval (if any) so tsx-watch hot-reload does not
  // stack a new handler on top of the old one each restart. Cheap and idempotent.
  stopExitSweeper();
  const handle = setInterval(() => processExpiredExits(io, Date.now()), 10_000);
  handle.unref();
  exitSweeperHandle = handle;
}

function stopExitSweeper(): void {
  if (exitSweeperHandle) {
    clearInterval(exitSweeperHandle);
    exitSweeperHandle = null;
  }
}

// R1 (audit H-3): rename a player id across every engine state that stores it.
// All engines keep player ids flat in state, so an in-place rename restores a
// seat without touching any engine logic. Per-game shapes (keep in sync if a
// future engine stores ids elsewhere):
//   snakes-ladders → state.players[].id
//   hangman        → state.playerOrder[]
//   sea-battle     → state.player1Id / player2Id / currentTurn (string id)
//   minesweeper    → state.playerOrder[]
//   juragan-kota   → state.players[].id / winner / pendingAction.* (source/targets/responded/tolakChain)
export function renameEnginePlayerId(gameType: string, state: unknown, oldId: string, newId: string): void {
  switch (gameType) {
    case 'snakes-ladders': {
      const s = state as { players?: { id: string }[] };
      for (const p of s.players ?? []) {
        if (p.id === oldId) p.id = newId;
      }
      break;
    }
    // hangman + minesweeper share the playerOrder[] shape.
    case 'hangman':
    case 'minesweeper': {
      const s = state as { playerOrder?: string[] };
      if (s.playerOrder) s.playerOrder = s.playerOrder.map((id) => (id === oldId ? newId : id));
      break;
    }
    case 'sea-battle': {
      const s = state as { player1Id?: string; player2Id?: string; currentTurn?: string };
      if (s.player1Id === oldId) s.player1Id = newId;
      if (s.player2Id === oldId) s.player2Id = newId;
      if (s.currentTurn === oldId) s.currentTurn = newId;
      break;
    }
    case 'juragan-kota': {
      const jk = state as JuraganKotaState;
      for (const p of jk.players ?? []) {
        if (p.id === oldId) p.id = newId;
      }
      if (jk.winner === oldId) jk.winner = newId;
      const pending = jk.pendingAction;
      if (pending) {
        if (pending.sourcePlayerId === oldId) pending.sourcePlayerId = newId;
        pending.targetPlayerIds = pending.targetPlayerIds.map((id) => (id === oldId ? newId : id));
        pending.respondedPlayerIds = pending.respondedPlayerIds.map((id) => (id === oldId ? newId : id));
        if (pending.tolakChain) {
          if (pending.tolakChain.initiatorTargetId === oldId) pending.tolakChain.initiatorTargetId = newId;
          if (pending.tolakChain.responderId === oldId) pending.tolakChain.responderId = newId;
        }
      }
      break;
    }
  }
}

// === TT-1: turn timeout (audit M-5) =========================================
// One AFK player must not freeze a room forever — guard without deciding
// outcomes. After TURN_TIMEOUT_MS idleness for the current player, the
// server plays a benign synthetic action for them, then the normal event
// pipeline announces it (game:state + turn). Synthetic actions are engine
// primitives (roll/pass) so the authoritative path is unchanged; the sweeper
// is testable with a synthetic clock like sweepRooms/expirePendingExits.
export const TURN_TIMEOUT_MS = 90_000;

export function isTurnTimeoutActive(instance: GameInstance): boolean {
  if ((instance.state as { winner?: unknown })?.winner != null) return false;
  if (instance.gameType === 'snakes-ladders' || instance.gameType === 'juragan-kota') return true;
  if (instance.gameType === 'minesweeper' || instance.gameType === 'sea-battle') {
    const phase = (instance.state as { phase?: string })?.phase;
    return phase === 'playing';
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

// Executed by processTimeouts; exported so tests can call it without the clock.
function syntheticActionFor(gameType: string): string {
  // snakes-ladders: authoritative random roll (neutral, server-side).
  // minesweeper: pass (engine accepts it in both modes since TT-1 — santai
  // = "skip", tantangan = "end the chain + skip"). Never collapses a result.
  // sea-battle: pass (server-synthetic only — never exposed as a FE button).
  // hangman: co-op outcome-driven, no benign stand-in — skip timeout for now.
  switch (gameType) {
    case 'snakes-ladders': return 'roll';
    case 'minesweeper': return 'pass';
    case 'sea-battle': return 'pass';
    case 'juragan-kota': return 'pass';
    default: return 'pass'; // hangman & future games — timeout is a pass
  }
}

// TT-1: op dst — see next block.
// TT-1: sweep idling games — tests drive this with a synthetic `now`.
export function processTimeouts(io: IO, now: number): void {
  for (const [, instance] of GAMES) {
    const elapsed = now - (instance.lastActionAt ?? now);
    if (elapsed < TURN_TIMEOUT_MS) continue;
    if (!isTurnTimeoutActive(instance)) continue;
    const currentId = computeNextTurnId(instance);
    if (!currentId) continue;

    // TT-1: skip disconnected seats — H3 grace owns them until the 60s exit
    // sweeper forfeits them. Timing out a grace seat would fight the grace
    // path and rotate the turn prematurely.
    const room = getRoom(instance.roomId);
    const pendingIds = new Set(room?.players.filter((p) => p.disconnected).map((p) => p.id) ?? []);
    if (pendingIds.has(currentId)) continue;

    const type = syntheticActionFor(instance.gameType);
    // Avoid an immediate infinite loop: two rapid synthetic failures would
    // auto-skip every other tick. Cap to one synthetic action per sweep.
    const engine = engines[instance.gameType];
    if (!engine) continue;

    let result: ReturnType<NonNullable<typeof engine>['handleAction']>;
    try {
      result = engine.handleAction(instance.state, currentId, { type } as never);
      instance.state = result.newState as never;
    } catch (err) {
      console.error(`[Timeout:${instance.gameType}] engine error`, err);
      continue;
    }

    // TT-1: still authority-tracked — reset the idle clock whether the
    // synthetic play succeeds (turn rotated) or is rejected (no clock slip).
    // Use the synthetic `now` (not wallclock) so tests that inject a fake clock
    // see a deterministic lastActionAt — the next sweep's `elapsed = now2 -
    // lastActionAt` is then predictable and boundary tests are valid.
    instance.lastActionAt = now;

    // Reuse the single canonical event dispatcher from broadcaster.ts.
    try {
      dispatchEngineEvents(io, instance, result.events, {
        projectState: stateForClient,
        projectSpectatorState: stateForSpectator,
        isPerPlayer: isPerPlayerGame(instance.gameType),
        games: GAMES,
        onAfterGameOver: (id) => {
          cancelBotTurn(id);
          evictDisconnectedPlayers(io, id);
          notifyPublicRoomsChanged();
        },
        getTimerMeta: (inst) => getTurnTimerMeta(inst, now),
      });
      if (result.events.some((e) => e.type !== 'error')) {
        io.to(instance.roomId).to(spectatorChannel(instance.roomId)).emit('game:action', {
          type: 'turnTimeout',
          who: currentId,
          timedOutAction: type,
        });
      }
      triggerBotTurn(io, instance.roomId);
    } catch (err) {
      console.error(`[Timeout:${instance.gameType}] dispatch error`, err);
    }
  }
}

export function startTimeoutSweeper(io: IO): void {
  // TT-1: matches the exit sweeper cadence — cheap check, lastAction is the only
  // interesting signal. `unref()` so a dev server can exit with Ctrl+C.
  // M-1: clear any prior handle so hot-reload does not stack intervals.
  stopTimeoutSweeper();
  const handle = setInterval(() => processTimeouts(io, Date.now()), 10_000);
  handle.unref();
  timeoutSweeperHandle = handle;
}

function stopTimeoutSweeper(): void {
  if (timeoutSweeperHandle) {
    clearInterval(timeoutSweeperHandle);
    timeoutSweeperHandle = null;
  }
}

// === Rate limiting (M7 + P1-5) ==============================================
// Tiny sliding-window limiter keyed by socket id / IP + event name. In-memory
// by design — bounded by MAX_RATE_BUCKETS with oldest-key eviction and managed
// expiry sweepers so idle keys never leak unboundedly.
interface RateBucket {
  timestamps: number[];
  expiresAt: number;
}

export const MAX_RATE_BUCKETS = 10_000;
const rateBuckets = new Map<string, RateBucket>();

const RATE_PREFIXES = [
  'create',
  'join',
  'sync',
  'spectate',
  'watch',
  'visibility',
  'bot',
  'act',
  'chat',
  'react',
  'select',
  'ready',
  'start',
  'rematch',
  'return',
] as const;

// P1-16: O(1) prefix deletes instead of O(N) full-Map key copy & scan.
export function clearRateLimitsForSocket(socketId: string): void {
  for (const prefix of RATE_PREFIXES) {
    rateBuckets.delete(`${prefix}:${socketId}`);
  }
}

export function allowEvent(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const existing = rateBuckets.get(key);
  const timestamps = existing ? existing.timestamps.filter((t) => now - t < windowMs) : [];

  if (timestamps.length >= max) {
    const latest = timestamps[timestamps.length - 1] ?? now;
    rateBuckets.delete(key);
    rateBuckets.set(key, { timestamps, expiresAt: latest + windowMs });
    return false;
  }

  if (!existing && rateBuckets.size >= MAX_RATE_BUCKETS) {
    const oldestKey = rateBuckets.keys().next().value;
    if (oldestKey !== undefined) {
      rateBuckets.delete(oldestKey);
    }
  }

  timestamps.push(now);
  rateBuckets.delete(key);
  rateBuckets.set(key, { timestamps, expiresAt: now + windowMs });
  return true;
}

export function sweepRateBuckets(now = Date.now()): void {
  for (const [key, entry] of rateBuckets) {
    if (now > entry.expiresAt) {
      rateBuckets.delete(key);
    }
  }
}

export function startRateBucketSweeper(): void {
  stopRateBucketSweeper();
  const handle = setInterval(() => sweepRateBuckets(Date.now()), 60_000);
  handle.unref();
  rateBucketSweeperHandle = handle;
}

export function stopRateBucketSweeper(): void {
  if (rateBucketSweeperHandle) {
    clearInterval(rateBucketSweeperHandle);
    rateBucketSweeperHandle = null;
  }
}

export function getRateBucketCount(): number {
  return rateBuckets.size;
}

// === Room TTL sweep (L1 + M-4 + P1-4) =======================================
// Pure sweep logic, separated from the interval so tests can drive it with a
// synthetic clock. L1: 'waiting' rooms whose host idles for hours would
// otherwise live forever. M-4: 'finished' rooms linger too when players sit on
// the winner modal without leaving — same 2h TTL, plus a defensive GAMES
// delete (broadcastGameOver normally removed the instance already).
// P1-4: emptied rooms (e.g. preserved emptied 'finished' rooms) expire after
// EMPTY_ROOM_TTL_MS so they cannot be used to exhaust MAX_ROOMS.
const PLAYING_MAX_IDLE_MS = 12 * 60 * 60 * 1000;

export function sweepRooms(now: number, io?: IO): void {
  let removedAny = false;
  for (const room of listRooms()) {
    if (room.players.length === 0) {
      const emptySince = getEmptyRoomSince(room.id) ?? room.createdAt;
      if (now - emptySince <= EMPTY_ROOM_TTL_MS) continue;
    } else if (room.state === 'playing') {
      const game = GAMES.get(room.id);
      const lastActive = game?.lastActionAt ?? room.createdAt;
      if (now - lastActive <= PLAYING_MAX_IDLE_MS) continue;
    } else if (now - room.createdAt <= 2 * 60 * 60 * 1000) {
      continue;
    }
    cancelBotTurn(room.id);
    GAMES.delete(room.id);
    if (io) {
      endRoomSpectators(io, room.id, 'Ruang telah ditutup');
    } else {
      clearRoomSpectators(room.id);
    }
    deleteRoom(room.id);
    removedAny = true;
    console.log(`[Sweeper] Removed stale ${room.state} room ${room.pin}`);
  }
  if (removedAny) {
    notifyPublicRoomsChanged();
  }
}

export function startRoomSweeper(io?: IO): void {
  // M-1: clear any prior handle so hot-reload does not stack intervals.
  stopRoomSweeper();
  const handle = setInterval(() => sweepRooms(Date.now(), io), 10 * 60 * 1000);
  handle.unref();
  roomSweeperHandle = handle;
}

function stopRoomSweeper(): void {
  if (roomSweeperHandle) {
    clearInterval(roomSweeperHandle);
    roomSweeperHandle = null;
  }
}

// M-1: dispose all sweepers on graceful shutdown (SIGTERM / SIGINT) so the
// intervals do not keep Node alive past process exit. Idempotent — safe to
// call from a SIGINT handler that's already run for SIGTERM.
export function stopAllSweepers(): void {
  stopExitSweeper();
  stopTimeoutSweeper();
  stopRoomSweeper();
  stopRateBucketSweeper();
  cancelAllBotTurns();
}

export function findGameForSocket(socketId: string): GameInstance | null {
  const room = findByPlayer(socketId);
  if (!room) return null;
  const instance = GAMES.get(room.id);
  if (instance && instance.playerOrder.includes(socketId)) return instance;
  return null;
}
