import { randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { Room, Player, GameType, PublicRoomSummary } from './types';
import { GAME_PLAYER_REQUIREMENTS } from './games/base';

const ROOMS = new Map<string, Room>();
const PIN_TO_ROOM = new Map<string, string>();
export const MAX_ROOMS = 1000;
export const EMPTY_ROOM_TTL_MS = 2 * 60_000;

// Server-only tracker of when an emptied 'finished' room became empty (P1-4).
const EMPTY_ROOM_SINCE = new Map<string, number>();

export function getEmptyRoomSince(roomId: string): number | undefined {
  return EMPTY_ROOM_SINCE.get(roomId);
}

// Server-only reconnect tokens keyed by `${roomId}:${nickname}` (never broadcast
// in Room/Player payloads). Proves seat ownership during room:sync reconnects.
const SEAT_TOKENS = new Map<string, string>();

function seatTokenKey(roomId: string, nickname: string): string {
  return `${roomId}:${nickname.trim().toLowerCase()}`;
}

export function issueSeatToken(roomId: string, nickname: string): string {
  const token = randomBytes(32).toString('hex');
  SEAT_TOKENS.set(seatTokenKey(roomId, nickname), token);
  return token;
}

export function verifySeatToken(roomId: string, nickname: string, candidate: unknown): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const expected = SEAT_TOKENS.get(seatTokenKey(roomId, nickname));
  if (!expected) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const candidateBuf = Buffer.from(candidate, 'utf8');
  if (expectedBuf.length !== candidateBuf.length) return false;
  return timingSafeEqual(expectedBuf, candidateBuf);
}

function clearRoomSeatTokens(roomId: string): void {
  const prefix = `${roomId}:`;
  for (const key of Array.from(SEAT_TOKENS.keys())) {
    if (key.startsWith(prefix)) SEAT_TOKENS.delete(key);
  }
}

// C2: socket→room O(1) index. Replaces the O(N×M) `Array.from(ROOMS.values())
// .find(r => r.players.some(p => p.id === socketId))` scan that ran on every
// event handler (room:leave, room:sync, disconnect, game:start, game:action,
// chat:message, reaction:send). Write in createRoom / joinRoom / leaveRoom;
// clear in leaveRoom. findByPlayer now consults the index first.
const SOCKET_TO_ROOM = new Map<string, string>();

// R1 (audit H-3): mid-game disconnects enter a grace window instead of being
// spliced out immediately — a page refresh or network blip must be able to
// reclaim the seat. Keyed by the OLD socket id. Deliberately NOT part of the
// Room type: pending exits are server-side state, never broadcast verbatim
// (clients only ever see the `disconnected` flag on the player list).
export interface PendingExit {
  roomId: string;
  nickname: string;
  at: number;
}
const PENDING_EXITS = new Map<string, PendingExit>();

// A consumed/returned pending exit carries its map key — every caller needs
// the old socket id to finish the exit (immediate path) or rename the seat.
export type ConsumedPendingExit = PendingExit & { socketId: string };

// Register a mid-game disconnect inside its grace window. Nickname matching on
// rejoin is safe because joinRoom (M-1) guarantees unique nicknames per room.
export function markPendingExit(socketId: string, room: Room, player: Player): void {
  PENDING_EXITS.set(socketId, { roomId: room.id, nickname: player.nickname, at: Date.now() });
  player.disconnected = true;
}

// Consume the pending exit for this room+nickname, if any. Returns undefined
// when no grace exit is pending — room:sync uses that to REFUSE the rejoin,
// which is what prevents hijacking the seat of an actively connected player.
export function takePendingExitByNickname(roomId: string, nickname: string): ConsumedPendingExit | undefined {
  for (const [socketId, entry] of PENDING_EXITS) {
    if (entry.roomId === roomId && entry.nickname === nickname) {
      PENDING_EXITS.delete(socketId);
      return { socketId, ...entry };
    }
  }
  return undefined;
}

// Pure sweep logic, separated from any interval so tests can drive expiry with
// a synthetic clock (same pattern as gameService.sweepRooms).
export function expirePendingExits(now: number, graceMs: number): ConsumedPendingExit[] {
  const expired: ConsumedPendingExit[] = [];
  for (const [socketId, entry] of PENDING_EXITS) {
    if (now - entry.at > graceMs) {
      PENDING_EXITS.delete(socketId);
      expired.push({ socketId, ...entry });
    }
  }
  return expired;
}

// Drop a pending exit outright — used when the exit is being processed
// immediately (explicit leave / expiry), making any record for that socket
// obsolete.
export function clearPendingExit(socketId: string): void {
  PENDING_EXITS.delete(socketId);
}

function clearRoomPendingExits(roomId: string): void {
  for (const [socketId, entry] of Array.from(PENDING_EXITS.entries())) {
    if (entry.roomId === roomId) PENDING_EXITS.delete(socketId);
  }
}

// R1: PIN lookup across ALL room states. findByPin only matches 'waiting'
// rooms (the join lock), but the mid-game rejoin needs to find a 'playing'
// room by the PIN in the page URL.
export function findRoomByPin(pin: string): Room | undefined {
  const id = PIN_TO_ROOM.get(pin);
  return id ? ROOMS.get(id) : undefined;
}

// R1: re-point the C2 index after a mid-game seat restore. The old socket is
// gone (its pending exit was just consumed) — leaving its entry would let a
// late duplicate disconnect packet still resolve findByPlayer and splice the
// freshly restored seat back out.
export function rebindSocketIndex(oldSocketId: string, newSocketId: string, roomId: string): void {
  if (SOCKET_TO_ROOM.get(oldSocketId) === roomId) SOCKET_TO_ROOM.delete(oldSocketId);
  SOCKET_TO_ROOM.set(newSocketId, roomId);
}

// M5: identity fields arrive from untrusted clients. Validate once at the door
// so oversized/hostile strings never enter ROOMS memory or get broadcast.
// S1: callers may pass any garbage (missing payload on room:create used to
// throw `data.name` inside the handler — uncaughtException pre-safeHandler),
// so a non-object payload is an error STRING, never an exception.
// `name` is host-only (room display name); joiners don't have it — see
// validatePlayer below for the joiner-side check.
export function validateIdentity(data: {
  name?: unknown; nickname?: unknown; color?: unknown; emoji?: unknown;
}): string | null {
  if (!data || typeof data !== 'object') return 'Data tidak valid';
  if (typeof data.name !== 'string' || data.name.trim().length === 0 || data.name.length > 40) {
    return 'Nama ruang harus 1-40 karakter';
  }
  return validatePlayer(data);
}

// Joiner payload — only nickname/color/emoji. No `name`: the room's name is
// already chosen by the host at create time and isn't something a joiner
// contributes. Keeping the two checks separate fixes the JoinRoom -> "Nama
// ruang harus 1-40 karakter" bug, where the joiner had no name field to send.
export function validatePlayer(data: {
  nickname?: unknown; color?: unknown; emoji?: unknown;
}): string | null {
  if (!data || typeof data !== 'object') return 'Data tidak valid';
  if (typeof data.nickname !== 'string' || data.nickname.trim().length === 0 || data.nickname.length > 24) {
    return 'Nickname harus 1-24 karakter';
  }
  if (typeof data.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(data.color)) {
    return 'Warna tidak valid';
  }
  // ≤8 code units covers emoji with surrogate pairs; longer input is abuse.
  if (typeof data.emoji !== 'string' || data.emoji.length === 0 || data.emoji.length > 8) {
    return 'Emoji tidak valid';
  }
  return null;
}

function evictOldestEmptyRoom(): boolean {
  let oldestId: string | null = null;
  let oldestSince = Infinity;
  for (const [roomId, since] of EMPTY_ROOM_SINCE) {
    const room = ROOMS.get(roomId);
    if (!room || room.players.length > 0) {
      EMPTY_ROOM_SINCE.delete(roomId);
      continue;
    }
    if (since < oldestSince) {
      oldestSince = since;
      oldestId = roomId;
    }
  }
  if (!oldestId) return false;
  deleteRoom(oldestId);
  return true;
}

function generatePin(): string {
  while (ROOMS.size >= MAX_ROOMS) {
    if (!evictOldestEmptyRoom()) {
      throw new Error('Server sedang penuh, coba lagi nanti');
    }
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    const pin = randomInt(100000, 1000000).toString();
    if (!PIN_TO_ROOM.has(pin)) return pin;
  }
  throw new Error('Gagal membuat kode ruang, coba lagi');
}

export function createRoom(data: { name: string; nickname: string; color: string; emoji: string }, socketId: string): Room {
  const cleanName = data.name.trim();
  const cleanNickname = data.nickname.trim();
  const player: Player = {
    id: socketId,
    nickname: cleanNickname,
    color: data.color,
    emoji: data.emoji,
    isHost: true,
    isReady: false,
    joinedAt: Date.now(),
  };

  const room: Room = {
    id: uuidv4(),
    pin: generatePin(),
    name: cleanName,
    gameType: null,
    hostId: socketId,
    players: [player],
    state: 'waiting',
    createdAt: Date.now(),
    isPublic: false,
  };

  ROOMS.set(room.id, room);
  PIN_TO_ROOM.set(room.pin, room.id);
  SOCKET_TO_ROOM.set(socketId, room.id);
  return room;
}

// M-1: a discriminated result instead of `Room | null` — null collapsed "bad
// PIN / full / in-progress" and "nickname already taken" into one generic
// error, so a joiner could never tell they picked a taken nickname.
export type JoinResult = { ok: true; room: Room } | { ok: false; error: string };

export function joinRoom(pin: string, data: { nickname: string; color: string; emoji: string }, socketId: string): JoinResult {
  const room = findByPin(pin);
  if (!room) return { ok: false, error: 'Kode ruang tidak valid atau ruang sudah penuh!' };
  if (room.state !== 'waiting') return { ok: false, error: 'Kode ruang tidak valid atau ruang sudah penuh!' };
  // C3 + P0-1: same socket joining again must not duplicate its player record
  // AND must not overwrite another member's seat token with a different nickname.
  const existingSelf = room.players.find((p) => p.id === socketId);
  const cleanNickname = data.nickname.trim();
  if (existingSelf) {
    if (existingSelf.nickname.trim().toLowerCase() !== cleanNickname.toLowerCase()) {
      return { ok: false, error: 'Kamu sudah bergabung di ruang ini!' };
    }
    return { ok: true, room };
  }
  if (room.players.length >= maxSlotsForRoom(room)) return { ok: false, error: 'Kode ruang tidak valid atau ruang sudah penuh!' };
  // Defensive: if the index already maps this socket to this room, the
  // membership is in sync; return current state without pushing.
  if (SOCKET_TO_ROOM.get(socketId) === room.id) return { ok: true, room };
  // M-1: reject a nickname another member already holds (trimmed, case-insensitive)
  if (room.players.some(p => p.nickname.trim().toLowerCase() === cleanNickname.toLowerCase())) {
    return { ok: false, error: 'Nickname sudah dipakai di ruang ini!' };
  }

  // P1-2: if everyone left a finished room (preserved as empty 'waiting' for F9
  // rejoin), promote the first returning player to host so the room never deadlocks.
  const isFirst = room.players.length === 0;
  const player: Player = {
    id: socketId,
    nickname: cleanNickname,
    color: data.color,
    emoji: data.emoji,
    isHost: isFirst,
    isReady: false,
    joinedAt: Date.now(),
  };
  if (isFirst) room.hostId = socketId;

  room.players.push(player);
  SOCKET_TO_ROOM.set(socketId, room.id);
  EMPTY_ROOM_SINCE.delete(room.id);
  return { ok: true, room };
}

export function leaveRoom(socketId: string): { roomId?: string; newHost?: Player; wasFinishedEmptied?: boolean } {
  const room = findByPlayer(socketId);
  if (!room) return {};

  const index = room.players.findIndex(p => p.id === socketId);
  if (index === -1) return {};

  const removed = room.players[index];
  room.players.splice(index, 1);
  SOCKET_TO_ROOM.delete(socketId);
  if (removed) {
    SEAT_TOKENS.delete(seatTokenKey(room.id, removed.nickname));
  }

  // Clean up immediately when only bots remain — bots never become host or hold
  // an empty finished room open for F9 rejoin.
  if (room.players.length > 0 && room.players.every((p) => p.isBot)) {
    ROOMS.delete(room.id);
    if (PIN_TO_ROOM.get(room.pin) === room.id) PIN_TO_ROOM.delete(room.pin);
    clearRoomSeatTokens(room.id);
    EMPTY_ROOM_SINCE.delete(room.id);
    clearRoomPendingExits(room.id);
    return { roomId: room.id };
  }

  // Assign new host if host left (bots never become host)
  if (room.hostId === socketId && room.players.length > 0) {
    const nextHost = room.players.find((p) => !p.isBot);
    if (nextHost) {
      nextHost.isHost = true;
      room.hostId = nextHost.id;
      return { roomId: room.id, newHost: nextHost };
    }
  }

  // Clean up empty rooms — EXCEPT 'finished' rooms, which the F9 rejoin flow
  // depends on staying alive briefly (EMPTY_ROOM_TTL_MS, or evicted first if
  // MAX_ROOMS is reached). Reset to 'waiting' so the next room:join via
  // findByPin admits the returning player back into the same room.
  if (room.players.length === 0) {
    if (room.state === 'finished') {
      room.state = 'waiting';
      EMPTY_ROOM_SINCE.set(room.id, Date.now());
      return { roomId: room.id, wasFinishedEmptied: true };
    }
    ROOMS.delete(room.id);
    if (PIN_TO_ROOM.get(room.pin) === room.id) PIN_TO_ROOM.delete(room.pin);
    clearRoomSeatTokens(room.id);
    EMPTY_ROOM_SINCE.delete(room.id);
    clearRoomPendingExits(room.id);
    return { roomId: room.id };
  }

  // H1 fix: still report the roomId so the caller can delete the matching
  // GAMES entry — the old `return {}` made the disconnect handler skip game
  // cleanup entirely, leaking one GameInstance per abandoned game forever.
  return { roomId: room.id };
}

export function toggleReady(socketId: string, ready: boolean): Room | null {
  const room = findByPlayer(socketId);
  if (!room || room.state !== 'waiting') return null;

  const player = room.players.find(p => p.id === socketId);
  if (player) player.isReady = ready;

  return room;
}

export function setGameType(socketId: string, gameType: GameType): Room | null {
  const room = findByPlayer(socketId);
  if (!room) return null;
  if (room.hostId !== socketId) return null;
  // SV-H6: refuse to switch games mid-match. Without this, the host could
  // flip room.gameType while GAMES still holds the old engine, and the next
  // game:action would resolve engines[room.gameType] to the new engine but
  // findGameForSocket would return the old instance — the new engine would
  // mutate the wrong state, then stateForClient would crash on a type mismatch.
  if (room.state === 'playing') return null;
  if (room.state === 'finished') {
    room.state = 'waiting';
    for (const p of room.players) {
      if (!p.isBot) p.isReady = false;
    }
  }

  room.gameType = gameType;
  return room;
}

export function canStartGame(roomId: string): boolean {
  const room = ROOMS.get(roomId);
  if (!room) return false;
  if (!room.gameType) return false;
  if (room.players.length < 2) return false;
  if (!room.players.some((p) => !p.isBot)) return false;
  if (room.players.some(p => !p.isReady && !p.isHost)) return false;
  return true;
}

export function setRoomState(roomId: string, state: Room['state']): void {
  const room = ROOMS.get(roomId);
  if (room) room.state = state;
}

// After a finished game, allow the host to start a new one in the same room.
// Clears ready flags (every player confirms again) and removes any finished
// GameInstance so the next `game:start` builds a fresh one. The GAMES Map
// entry must be deleted — otherwise `findGameForSocket` (gameService.ts) still
// points at the old `state.winner` and `game:action` returns early (line 207).
export function resetRoomForNewGame(roomId: string): Room | null {
  const room = ROOMS.get(roomId);
  if (!room) return null;
  for (const p of room.players) {
    if (!p.isBot) p.isReady = false;
  }
  room.state = 'waiting';
  return room;
}

const BOT_NAMES = ['Bot Budi', 'Bot Sinta', 'Bot Raka', 'Bot Naya', 'Bot Dito', 'Bot Lala'] as const;
const BOT_COLORS = ['#4ECDC4', '#FFE66D', '#A78BFA', '#34D399', '#FB923C', '#60A5FA'] as const;

/** Maximum player slots allowed in a room based on its selected game type. */
export function maxSlotsForRoom(room: Room): number {
  return room.gameType ? GAME_PLAYER_REQUIREMENTS[room.gameType].max : 4;
}

export type AddBotResult = { ok: true; room: Room; bot: Player } | { ok: false; error: string };
export type RemoveBotResult = { ok: true; room: Room } | { ok: false; error: string };

/** Add a ready bot player to the host's waiting room if slots remain. */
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
  let nickname: string | undefined = BOT_NAMES.find((n) => !takenNames.has(n.toLowerCase()));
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

/** Remove a bot player from the host's waiting room by bot ID. */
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

export function getRoom(roomId: string): Room | undefined {
  return ROOMS.get(roomId);
}

export function findByPin(pin: string): Room | undefined {
  const room = findRoomByPin(pin);
  return room && room.state === 'waiting' ? room : undefined;
}

export function findByPlayer(socketId: string): Room | undefined {
  // C2: O(1) lookup via SOCKET_TO_ROOM. The old linear scan was O(N×M) and
  // ran on every event handler — the bottleneck for any non-trivial room count.
  const roomId = SOCKET_TO_ROOM.get(socketId);
  if (!roomId) return undefined;
  const room = ROOMS.get(roomId);
  if (!room) {
    // Index drift: the room vanished but the entry remained. Defensive cleanup.
    SOCKET_TO_ROOM.delete(socketId);
    return undefined;
  }
  // Final sanity: the player must still be in the room. This protects against
  // any path that mutates room.players without going through leaveRoom.
  if (!room.players.some(p => p.id === socketId)) {
    SOCKET_TO_ROOM.delete(socketId);
    return undefined;
  }
  return room;
}

// SV-H4: re-attach a freshly-reconnected socket to its existing player
// record by nickname. Socket.io assigns a new id on every transport reset, so
// findByPlayer(newId) misses; without this path, a brief network blip locked
// the player out of their own room until reset.
//
// Only valid in 'waiting' rooms — mid-game re-attach would race with the
// active engine (engine state references old player id in playerOrder etc).
// Returns the updated room or null if no matching player was found.
export function reattachPlayer(
  newSocketId: string,
  nickname: string,
  pin: string,
  seatToken?: string,
  beforeRebind?: () => void,
): { room: Room; player: Player; oldSocketId: string } | null {
  const room = findByPin(pin);
  if (!room) return null;
  if (room.state !== 'waiting') return null;
  const existing = room.players.find(p => p.nickname === nickname);
  if (!existing || existing.isBot) return null;
  if (!verifySeatToken(room.id, existing.nickname, seatToken)) return null;
  beforeRebind?.();
  const oldSocketId = existing.id;
  // If the old id is still in the index (e.g. a stale entry from a prior
  // socket that never had its leave handler run), clear it.
  if (oldSocketId !== newSocketId) {
    SOCKET_TO_ROOM.delete(oldSocketId);
    existing.id = newSocketId;
    if (room.hostId === oldSocketId) {
      room.hostId = newSocketId;
    }
  }
  SOCKET_TO_ROOM.set(newSocketId, room.id);
  return { room, player: existing, oldSocketId };
}

export function listRooms(): Room[] {
  return Array.from(ROOMS.values());
}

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
      spectatable: room.state === 'playing',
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

export function deleteRoom(roomId: string): void {
  const room = ROOMS.get(roomId);
  if (room) {
    for (const p of room.players) {
      if (SOCKET_TO_ROOM.get(p.id) === roomId) SOCKET_TO_ROOM.delete(p.id);
    }
    if (PIN_TO_ROOM.get(room.pin) === roomId) PIN_TO_ROOM.delete(room.pin);
  }
  ROOMS.delete(roomId);
  clearRoomSeatTokens(roomId);
  EMPTY_ROOM_SINCE.delete(roomId);
  clearRoomPendingExits(roomId);
}
