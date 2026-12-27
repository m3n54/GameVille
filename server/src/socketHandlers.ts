import { isIP } from 'net';
import { createInstance, validateGameComposition } from './games/base';
import {
  GAMES,
  engines,
  stateForClient,
  stateForSpectator,
  isPerPlayerGame,
  endRoomSpectators,
  setPublicRoomsNotifier,
  processPlayerExit,
  allowEvent,
  findGameForSocket,
  clearRateLimitsForSocket,
  renameEnginePlayerId,
  computeNextTurnId,
  evictDisconnectedPlayers,
  getTurnTimerMeta,
  triggerBotTurn,
} from './gameService';
import { cancelBotTurn } from './bots/botRunner';
import {
  broadcastGameState,
  dispatchEngineEvents,
  type IOServer,
  type GameSocket,
} from './broadcaster';
import {
  createRoom,
  joinRoom,
  toggleReady,
  setGameType,
  setRoomVisibility,
  listPublicRooms,
  canStartGame,
  setRoomState,
  getRoom,
  findByPlayer,
  validateIdentity,
  validatePlayer,
  resetRoomForNewGame,
  reattachPlayer,
  findByPin,
  findRoomByPin,
  maxSlotsForRoom,
  takePendingExitByNickname,
  rebindSocketIndex,
  issueSeatToken,
  verifySeatToken,
  addBotToRoom,
  removeBotFromRoom,
} from './rooms';
import {
  addSpectator,
  removeSpectator,
  getSpectatorCount,
  getSpectatedRoom,
  spectatorChannel,
} from './spectators';
import type { GameType, Room } from './types';

type IO = IOServer;

// === S1: guarded listener registration (audit H1) ============================
// socket.io invokes listeners inside process.nextTick WITHOUT a try/catch —
// one synchronous throw becomes an uncaughtException that kills the process
// and every in-memory room with it. Pre-S1, `data.ready` / `data.gameType` /
// `data.pin` / `callback(...)` on malformed or missing payloads were exactly
// such throws, reachable by any raw client (CORS admits requests without an
// Origin header). Every listener below is registered through this wrapper.
export function safeHandler<A extends unknown[]>(
  name: string,
  socket: GameSocket,
  fn: (...args: A) => void,
): (...args: A) => void {
  return (...args: A) => {
    try {
      fn(...args);
    } catch (err) {
      console.error(`[Handler:${name}]`, err);
      const lastArg = args[args.length - 1];
      if (typeof lastArg === 'function') {
        try {
          (lastArg as (ack: { ok: false; error: string }) => void)({
            ok: false,
            error: 'Terjadi kesalahan internal',
          });
        } catch (ackErr) {
          console.error(`[Handler:${name}:ack]`, ackErr);
        }
      }
      socket.emit('room:error', { message: 'Terjadi kesalahan internal' });
    }
  };
}

// Runtime allow-list for game:select. TS unions don't exist on the wire — a raw
// client could otherwise write arbitrary strings into room.gameType (harmless
// today because game:start re-resolves the engine, but hostile garbage in the
// shared Room object is broadcast to every client).
const GAME_TYPES: readonly GameType[] = ['snakes-ladders', 'hangman', 'sea-battle', 'minesweeper', 'juragan-kota'];

function firstHeaderValue(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function extractValidIp(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = trimmed.startsWith('[') && trimmed.endsWith(']')
    ? trimmed.slice(1, -1)
    : trimmed;
  return isIP(candidate) !== 0 ? candidate : null;
}

function isLoopbackIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function clientIpKey(
  socket: Pick<GameSocket, 'handshake'>,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (env.VITEST) return null;
  const trustProxy = env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1';
  const isProd = env.NODE_ENV === 'production';

  if (trustProxy) {
    const headers = socket.handshake.headers;
    const cfIp = extractValidIp(firstHeaderValue(headers['cf-connecting-ip']));
    if (cfIp) {
      if (!isProd && isLoopbackIp(cfIp)) return null;
      return cfIp;
    }
    const xffRaw = firstHeaderValue(headers['x-forwarded-for']);
    if (xffRaw) {
      for (const part of xffRaw.split(',')) {
        const parsed = extractValidIp(part);
        if (parsed) {
          if (!isProd && isLoopbackIp(parsed)) return null;
          return parsed;
        }
      }
    }
  }

  const raw = socket.handshake.address;
  if (!raw) return null;
  if (!isProd && isLoopbackIp(raw)) return null;
  return raw;
}

function allowSocketAndIp(socket: GameSocket, bucket: string, maxPerSocket: number, maxPerIp: number, windowMs: number): boolean {
  if (!allowEvent(`${bucket}:${socket.id}`, maxPerSocket, windowMs)) return false;
  const ip = clientIpKey(socket);
  if (ip && !allowEvent(`ip:${bucket}:${ip}`, maxPerIp, windowMs)) return false;
  return true;
}

export function registerSocketHandlers(io: IO): void {
  let lastPublicRoomsJson = JSON.stringify(listPublicRooms(getSpectatorCount));

  const broadcastPublicRooms = (): void => {
    const summaries = listPublicRooms(getSpectatorCount);
    const json = JSON.stringify(summaries);
    if (json === lastPublicRoomsJson) return;
    lastPublicRoomsJson = json;
    io.to('lobby:watchers').emit('lobby:rooms', summaries);
  };

  setPublicRoomsNotifier(() => broadcastPublicRooms());

  const leaveSpectatingIfAny = (sock: GameSocket): void => {
    const removed = removeSpectator(sock.id);
    if (!removed) return;
    sock.leave(spectatorChannel(removed.roomId));
    io.to(removed.roomId).to(spectatorChannel(removed.roomId)).emit('spectator:count', removed.count);
    broadcastPublicRooms();
  };

  io.on('connection', (socket) => {
    console.log(`[+] Player connected: ${socket.id}`);

    // === PUBLIC LOBBY & SPECTATOR EVENTS ===

    socket.on('lobby:watch', safeHandler('lobby:watch', socket, () => {
      if (!allowEvent(`watch:${socket.id}`, 15, 60_000)) return;
      socket.join('lobby:watchers');
      socket.emit('lobby:rooms', listPublicRooms(getSpectatorCount));
    }));

    socket.on('lobby:unwatch', safeHandler('lobby:unwatch', socket, () => {
      socket.leave('lobby:watchers');
    }));

    socket.on('room:setVisibility', safeHandler('room:setVisibility', socket, (data, callback?: (ack: { ok: boolean; error?: string }) => void) => {
      const reply = (ack: { ok: boolean; error?: string }) => {
        if (typeof callback === 'function') callback(ack);
        else if (!ack.ok && ack.error) socket.emit('room:error', { message: ack.error });
      };
      if (!allowEvent(`visibility:${socket.id}`, 10, 10_000)) {
        reply({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      if (!data || typeof data !== 'object' || typeof data.isPublic !== 'boolean') {
        reply({ ok: false, error: 'Data tidak valid' });
        return;
      }
      const res = setRoomVisibility(socket.id, data.isPublic);
      if (!res.ok) {
        reply({ ok: false, error: res.error });
        return;
      }
      if (!data.isPublic) {
        endRoomSpectators(io, res.room.id, 'Ruang dijadikan privat oleh host');
      }
      io.to(res.room.id).emit('room:state', res.room);
      broadcastPublicRooms();
      reply({ ok: true });
    }));

    socket.on('room:spectate', safeHandler('room:spectate', socket, (data, callback) => {
      if (typeof callback !== 'function') return;
      if (!allowSocketAndIp(socket, 'spectate', 15, 60, 60_000)) {
        callback({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      if (!data || typeof data !== 'object' || typeof data.pin !== 'string') {
        callback({ ok: false, error: 'Kode ruang tidak valid' });
        return;
      }
      if (findByPlayer(socket.id)) {
        callback({ ok: false, error: 'Keluar dari ruang aktif terlebih dahulu sebelum menonton' });
        return;
      }
      const room = findRoomByPin(data.pin.trim());
      if (!room || !room.isPublic) {
        callback({ ok: false, error: 'Ruang tidak ditemukan atau tidak dapat ditonton' });
        return;
      }
      if (room.state === 'waiting') {
        callback({ ok: false, error: 'Permainan belum dimulai' });
        return;
      }
      if (room.state === 'finished') {
        callback({ ok: false, error: 'Permainan sudah selesai' });
        return;
      }

      const prevRoomId = getSpectatedRoom(socket.id);
      const added = addSpectator(room.id, socket.id);
      if (!added.ok) {
        callback({ ok: false, error: added.error });
        return;
      }
      if (prevRoomId && prevRoomId !== room.id) {
        socket.leave(spectatorChannel(prevRoomId));
        io.to(prevRoomId).to(spectatorChannel(prevRoomId)).emit('spectator:count', getSpectatorCount(prevRoomId));
      }

      socket.join(spectatorChannel(room.id));
      io.to(room.id).to(spectatorChannel(room.id)).emit('spectator:count', added.count);
      broadcastPublicRooms();

      let gameSnapshot: unknown = null;
      let turnPlayerId: string | undefined;
      let timerMeta: ReturnType<typeof getTurnTimerMeta> = null;
      const instance = GAMES.get(room.id);
      const engine = engines[room.gameType ?? ''];
      if (instance && engine && room.state === 'playing') {
        gameSnapshot = stateForSpectator(instance.gameType, instance.state);
        turnPlayerId = computeNextTurnId(instance) ?? undefined;
        timerMeta = getTurnTimerMeta(instance);
      }

      callback({
        ok: true,
        room,
        gameState: gameSnapshot,
        turnPlayerId,
        turnRemainingMs: timerMeta?.turnRemainingMs ?? null,
        turnDurationMs: timerMeta?.turnDurationMs,
        spectatorCount: added.count,
      });
    }));

    socket.on('room:leaveSpectate', safeHandler('room:leaveSpectate', socket, (callback?: (ack: { ok: boolean }) => void) => {
      leaveSpectatingIfAny(socket);
      if (typeof callback === 'function') callback({ ok: true });
    }));

    // === ROOM EVENTS ===

    socket.on('room:create', safeHandler('room:create', socket, (data, callback) => {
      if (typeof callback !== 'function') return;
      const ack = callback;

      if (!data || typeof data !== 'object') {
        ack({ ok: false, error: 'Data tidak valid' });
        return;
      }

      if (!allowSocketAndIp(socket, 'create', 5, 20, 60_000)) {
        ack({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      const invalid = validateIdentity(data);
      if (invalid) {
        ack({ ok: false, error: invalid });
        return;
      }

      // P1-1: prevent multi-room membership corruption on the singleton socket.
      let exitedPrevRoom = false;
      const prevRoom = findByPlayer(socket.id);
      if (prevRoom) {
        if (prevRoom.state === 'playing') {
          ack({ ok: false, error: 'Keluar dari permainan aktif terlebih dahulu' });
          return;
        }
        socket.leave(prevRoom.id);
        processPlayerExit(io, socket.id, { immediate: true });
        exitedPrevRoom = true;
      }

      let room: Room;
      try {
        room = createRoom(data, socket.id);
      } catch (err) {
        if (exitedPrevRoom) broadcastPublicRooms();
        ack({ ok: false, error: err instanceof Error ? err.message : 'Gagal membuat ruang' });
        return;
      }
      const cleanNickname = data.nickname.trim();
      const seatToken = issueSeatToken(room.id, cleanNickname);
      leaveSpectatingIfAny(socket);
      socket.join(room.id);
      socket.data.nickname = cleanNickname;
      socket.data.exited = false;
      ack({ ok: true, room, seatToken });
      broadcastPublicRooms();
      console.log(`[Room] Created: ${room.pin} by ${cleanNickname}`);
    }));

    socket.on('room:join', safeHandler('room:join', socket, (data, callback) => {
      if (typeof callback !== 'function') return;
      const ack = callback;

      // M7: rate-limit joins to blunt PIN enumeration.
      if (!allowSocketAndIp(socket, 'join', 10, 40, 60_000)) {
        ack({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      // S1: covers data === undefined/null/primitive before field access below.
      if (!data || typeof data !== 'object' || typeof data.pin !== 'string') {
        ack({ ok: false, error: 'Kode ruang tidak valid' });
        return;
      }
      const invalid = validatePlayer(data);
      if (invalid) {
        ack({ ok: false, error: invalid });
        return;
      }

      // P1-1 + P2-5: pre-validate target room before exiting prevRoom so a bad
      // PIN or taken nickname never ejects the player from their current room.
      let exitedPrevRoom = false;
      const prevRoom = findByPlayer(socket.id);
      if (prevRoom && prevRoom.pin !== data.pin) {
        if (prevRoom.state === 'playing') {
          ack({ ok: false, error: 'Keluar dari permainan aktif terlebih dahulu' });
          return;
        }
        const targetRoom = findByPin(data.pin);
        if (!targetRoom || targetRoom.state !== 'waiting' || targetRoom.players.length >= maxSlotsForRoom(targetRoom)) {
          ack({ ok: false, error: 'Kode ruang tidak valid atau ruang sudah penuh!' });
          return;
        }
        const cleanTargetNick = data.nickname.trim().toLowerCase();
        if (targetRoom.players.some((p) => p.nickname.trim().toLowerCase() === cleanTargetNick)) {
          ack({ ok: false, error: 'Nickname sudah dipakai di ruang ini!' });
          return;
        }
        socket.leave(prevRoom.id);
        processPlayerExit(io, socket.id, { immediate: true });
        exitedPrevRoom = true;
      }

      const result = joinRoom(data.pin, data, socket.id);
      if (!result.ok) {
        if (exitedPrevRoom) broadcastPublicRooms();
        ack({ ok: false, error: result.error });
        return;
      }
      const room = result.room;
      const member = room.players.find((p) => p.id === socket.id);
      const cleanNickname = member ? member.nickname : data.nickname.trim();
      const seatToken = issueSeatToken(room.id, cleanNickname);
      leaveSpectatingIfAny(socket);
      socket.join(room.id);
      socket.data.nickname = cleanNickname;
      socket.data.exited = false;
      ack({ ok: true, room, seatToken });
      // Single source of truth for membership: everyone gets the fresh list.
      io.to(room.id).emit('player:update', room.players);
      broadcastPublicRooms();
      console.log(`[Room] Joined: ${data.pin} by ${cleanNickname}`);
    }));

    socket.on('room:returnToLobby', safeHandler('room:returnToLobby', socket, () => {
      if (!allowEvent(`return:${socket.id}`, 5, 10_000)) {
        socket.emit('room:error', { message: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      const room = findByPlayer(socket.id);
      if (!room || room.state !== 'finished') return;
      if (room.hostId !== socket.id) {
        socket.emit('room:error', { message: 'Hanya host yang bisa mengembalikan ruang ke lobby' });
        return;
      }
      const reset = resetRoomForNewGame(room.id);
      cancelBotTurn(room.id);
      GAMES.delete(room.id);
      if (reset) {
        endRoomSpectators(io, room.id, 'Permainan kembali ke lobby');
        io.to(room.id).emit('player:update', reset.players);
        io.to(room.id).emit('room:state', reset);
        broadcastPublicRooms();
      }
    }));

    // Same shared exit path as disconnect — leaving via the button mid-game used
    // to strand a ghost in the engine's turn rotation (H2).
    // SV-H5: ack the client so the UI can stop its loading state immediately
    // instead of waiting for the next room:sync or the next mount to recover.
    // C1: the disconnect handler will fire too — claimExit below is what makes
    // that second call safe (the guard moved here from the now socket-less
    // processPlayerExit). socket.leave is idempotent.
    // R1: an explicit leave is ALWAYS immediate — grace only softens LOST
    // connections, never a deliberate "Keluar".
    socket.on('room:leave', safeHandler('room:leave', socket, (callback?: (ack: { ok: boolean }) => void) => {
      const room = findByPlayer(socket.id);
      // P0-2: leave Socket.IO room BEFORE processPlayerExit emits player:update
      // so the departing socket never receives its old room's player list back.
      if (room) socket.leave(room.id);
      if (claimExit(socket)) processPlayerExit(io, socket.id, { immediate: true });
      socket.data.nickname = undefined;
      broadcastPublicRooms();
      if (typeof callback === 'function') callback({ ok: true });
    }));

    // Client asks for room state after navigation or reconnect (same membership).
    // Membership is the source of truth — must work in any room state
    // (waiting/playing/finished), so we look up by member and verify the PIN
    // matches rather than searching by PIN (findByPin only returns 'waiting'
    // rooms, which would break mid-game recovery).
    // SV-H4: if findByPlayer misses (the socket id changed on reconnect), fall
    // back to reattaching by nickname on a waiting room.
    // R1 (audit H-3): mid-game reconnect is no longer a dead end — after the
    // waiting-room reattach fails, a seat left by a grace-window disconnect is
    // restored (see restoreMidGameSeat) and falls through to the SAME snapshot
    // ack as any other member (gameState + turnPlayerId).
    socket.on('room:sync', safeHandler('room:sync', socket, (data, callback) => {
      // S1: an omitted ack makes `callback(...)` below throw; refuse — there is
      // nobody to answer. Same for a missing/non-object payload (data.pin).
      if (typeof callback !== 'function') return;
      if (!allowSocketAndIp(socket, 'sync', 15, 60, 60_000)) {
        callback({ ok: false, error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      if (!data || typeof data !== 'object' || typeof data.pin !== 'string') {
        callback({ ok: false, error: 'Kode ruang tidak valid' });
        return;
      }

      const nickname = (typeof data.nickname === 'string' && data.nickname.length > 0
        ? data.nickname
        : undefined)
        ?? socket.data.nickname;
      const seatToken = typeof data.seatToken === 'string' && data.seatToken.length > 0
        ? data.seatToken
        : undefined;

      let memberRoom = findByPlayer(socket.id);
      if (memberRoom && memberRoom.pin !== data.pin && memberRoom.state === 'playing') {
        callback({ ok: false, error: 'Keluar dari permainan aktif terlebih dahulu' });
        return;
      }
      const prevRoomToExit = memberRoom && memberRoom.pin !== data.pin ? memberRoom : undefined;
      const exitPrevRoom = prevRoomToExit
        ? () => {
            socket.leave(prevRoomToExit.id);
            processPlayerExit(io, socket.id, { immediate: true });
            broadcastPublicRooms();
          }
        : undefined;

      if ((!memberRoom || memberRoom.pin !== data.pin) && data.pin) {
        if (nickname && seatToken) {
          const reattach = reattachPlayer(socket.id, nickname, data.pin, seatToken, exitPrevRoom);
          if (reattach) {
            memberRoom = reattach.room;
            if (reattach.oldSocketId !== socket.id) {
              io.sockets.sockets.get(reattach.oldSocketId)?.leave(memberRoom.id);
            }
            leaveSpectatingIfAny(socket);
            socket.data.nickname = nickname;
            socket.data.exited = false;
            socket.join(memberRoom.id);
            io.to(memberRoom.id).emit('player:update', memberRoom.players);
          }
        }
      }
      // R1 (audit H-3): mid-game seat restore. Requires matching seatToken so
      // another player cannot hijack a disconnected seat using public nicknames.
      if ((!memberRoom || memberRoom.pin !== data.pin) && data.pin && nickname && seatToken) {
        const restored = restoreMidGameSeat(io, socket, data.pin, nickname, seatToken, exitPrevRoom);
        if (restored) {
          memberRoom = restored;
          leaveSpectatingIfAny(socket);
          broadcastPublicRooms();
        }
      }
      if (!memberRoom || memberRoom.pin !== data.pin) {
        callback({ ok: false, error: 'Kamu bukan anggota ruang ini' });
        return;
      }
      socket.join(memberRoom.id);

      // Mid-game recovery: replay current game state + whose turn it is, so a
      // refreshed tab re-enters the game instead of dead-ending in the lobby.
      let gameSnapshot: unknown = null;
      let turnPlayerId: string | undefined;
      const instance = GAMES.get(memberRoom.id);
      const engine = engines[memberRoom.gameType ?? ''];
      let timerMeta: ReturnType<typeof getTurnTimerMeta> = null;
      if (instance && engine && (memberRoom.state === 'playing' || memberRoom.state === 'finished')) {
        gameSnapshot = stateForClient(instance.gameType, instance.state, socket.id);
        turnPlayerId = computeNextTurnId(instance) ?? undefined;
        timerMeta = getTurnTimerMeta(instance);
      }
      callback({
        ok: true,
        room: memberRoom,
        gameState: gameSnapshot,
        turnPlayerId,
        turnRemainingMs: timerMeta?.turnRemainingMs ?? null,
        turnDurationMs: timerMeta?.turnDurationMs,
      });
    }));

    socket.on('player:ready', safeHandler('player:ready', socket, (data) => {
      if (!allowEvent(`ready:${socket.id}`, 15, 10_000)) return;
      // S1: `data.ready` on a missing payload used to throw inside the listener
      // (uncaughtException → dead process). Tolerate only well-formed input.
      if (!data || typeof data.ready !== 'boolean') return;
      const room = toggleReady(socket.id, data.ready);
      if (room) {
        io.to(room.id).emit('player:update', room.players);
      }
    }));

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
      broadcastPublicRooms();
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
      broadcastPublicRooms();
      reply({ ok: true });
    }));

    socket.on('game:start', safeHandler('game:start', socket, () => {
      if (!allowEvent(`start:${socket.id}`, 5, 10_000)) {
        socket.emit('room:error', { message: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      const roomData = findByPlayer(socket.id);
      if (!roomData) {
        socket.emit('room:error', { message: 'Kamu belum bergabung di ruang manapun' });
        return;
      }
      if (roomData.hostId !== socket.id) {
        socket.emit('room:error', { message: 'Hanya host yang bisa memulai game' });
        return;
      }

      if (roomData.state !== 'waiting') {
        if (roomData.state === 'finished') {
          // P1-3: transition 'finished' → 'waiting' and clear stale GAMES without
          // wiping player readiness right before canStartGame() runs.
          setRoomState(roomData.id, 'waiting');
          GAMES.delete(roomData.id);
          evictDisconnectedPlayers(io, roomData.id);
          io.to(roomData.id).emit('room:state', roomData);
        } else {
          socket.emit('room:error', { message: 'Game sudah dimulai!' });
          return;
        }
      }
      // SV-H1: previously these all returned silently, leaving the host staring
      // at a dead Mulai button. Each path now sends a specific error so the
      // GameErrorBanner can show what was wrong.
      if (!canStartGame(roomData.id)) {
        if (roomData.state === 'waiting') {
          endRoomSpectators(io, roomData.id, 'Permainan kembali ke lobby');
          broadcastPublicRooms();
        }
        socket.emit('room:error', { message: 'Belum bisa mulai: minimal 2 pemain dan semua siap' });
        return;
      }
      const startError = validateGameStartRequirements(roomData);
      if (startError) {
        if (roomData.state === 'waiting') {
          endRoomSpectators(io, roomData.id, 'Permainan kembali ke lobby');
          broadcastPublicRooms();
        }
        socket.emit('room:error', { message: startError });
        return;
      }

      launchGame(io, roomData, broadcastPublicRooms);
    }));

    // WS-E: 1-click rematch from finished game
    socket.on('game:rematch', safeHandler('game:rematch', socket, () => {
      if (!allowEvent(`rematch:${socket.id}`, 5, 10_000)) {
        socket.emit('room:error', { message: 'Terlalu banyak percobaan. Coba lagi nanti.' });
        return;
      }
      const roomData = findByPlayer(socket.id);
      if (!roomData) {
        socket.emit('room:error', { message: 'Kamu belum bergabung di ruang manapun' });
        return;
      }
      if (roomData.hostId !== socket.id) {
        socket.emit('room:error', { message: 'Hanya host yang bisa memulai rematch' });
        return;
      }
      if (roomData.state === 'playing') {
        socket.emit('room:error', { message: 'Rematch hanya bisa dilakukan setelah game selesai' });
        return;
      }
      // P1-4: clear any grace-window disconnected ghosts before validating composition.
      evictDisconnectedPlayers(io, roomData.id);
      if (roomData.players.length < 2) {
        socket.emit('room:error', { message: 'Minimal 2 pemain untuk memulai game' });
        return;
      }
      if (roomData.state !== 'finished') {
        socket.emit('room:error', { message: 'Rematch hanya bisa dilakukan setelah game selesai' });
        return;
      }
      const startError = validateGameStartRequirements(roomData);
      if (startError) {
        socket.emit('room:error', { message: startError });
        return;
      }

      // Set all players ready
      for (const p of roomData.players) {
        p.isReady = true;
      }
      io.to(roomData.id).to(spectatorChannel(roomData.id)).emit('player:update', roomData.players);

      GAMES.delete(roomData.id);
      launchGame(io, roomData, broadcastPublicRooms);
    }));

    socket.on('game:action', safeHandler('game:action', socket, (data) => {
      // S1 (audit M-3): game:action used to be the only un-rate-limited gameplay
      // event — a raw client could flood the engine dispatch at wire speed.
      // 30/10s is far above any real turn-based cadence (reveal chains included).
      if (!allowEvent(`act:${socket.id}`, 30, 10_000)) return;
      // S1: `data.type` is read by the M2 check below BEFORE the engine
      // try/catch — a missing payload used to throw outside any guard.
      if (!data || typeof data.type !== 'string') return;

      const instance = findGameForSocket(socket.id);
      if (!instance) return;

      // Single source of truth: engine's state.winner — block actions after game over
      const currentState = instance.state as { winner?: string | null };
      if (currentState.winner) return;

      const engine = engines[instance.gameType];
      if (!engine) return;

      // M2: config actions decide how the whole match plays — host-only.
      const room = getRoom(instance.roomId);
      if (data.type === 'config' && room && room.hostId !== socket.id) {
        socket.emit('room:error', { message: 'Hanya host yang bisa mengatur permainan' });
        return;
      }

      // P2-1: 'pass' is only user-accessible in Minesweeper tantangan mode;
      // sea-battle and minesweeper santai 'pass' are server-synthetic timeout only.
      if (data.type === 'pass') {
        const isMinesweeperTantangan =
          instance.gameType === 'minesweeper' &&
          (instance.state as { mode?: string }).mode === 'tantangan';
        if (!isMinesweeperTantangan) {
          socket.emit('room:error', { message: 'Aksi lewati giliran tidak tersedia pada mode ini' });
          return;
        }
      }

      // H2: widen try/catch to cover BOTH engine.handleAction AND the events
      // dispatch loop — a throw in any event branch (e.g. stateForClient on a
      // half-mutated state) must not kill the worker or leave the client hanging.
      let result;
      try {
        result = engine.handleAction(instance.state, socket.id, data);
        instance.state = result.newState;
        if (data.type !== 'jk:moveWildcard' && result.events.some((e) => e.type !== 'error')) {
          instance.lastActionAt = Date.now();
        }
      } catch (err) {
        socket.emit('room:error', { message: 'Internal game error' });
        console.error('Game action error (engine):', err);
        return;
      }

      // Process all events via the single canonical broadcaster dispatcher.
      try {
        dispatchEngineEvents(io, instance, result.events, {
          projectState: stateForClient,
          projectSpectatorState: stateForSpectator,
          isPerPlayer: isPerPlayerGame(instance.gameType),
          games: GAMES,
          actingSocket: socket,
          onAfterGameOver: (id) => {
            cancelBotTurn(id);
            evictDisconnectedPlayers(io, id);
            broadcastPublicRooms();
          },
          getTimerMeta: (inst) => getTurnTimerMeta(inst),
        });
        triggerBotTurn(io, instance.roomId);
      } catch (err) {
        socket.emit('room:error', { message: 'Internal game error' });
        console.error('Game action error (events):', err);
      }
    }));

    socket.on('game:select', safeHandler('game:select', socket, (data) => {
      if (!allowEvent(`select:${socket.id}`, 15, 10_000)) return;
      // S1: `data.gameType` on a missing payload used to throw inside the
      // listener; validate object shape + runtime allow-list before writing
      // anything into the shared Room.
      if (!data || typeof data.gameType !== 'string' || !(GAME_TYPES as readonly string[]).includes(data.gameType)) {
        socket.emit('room:error', { message: 'Permainan tidak dikenal' });
        return;
      }
      const room = setGameType(socket.id, data.gameType);
      if (room) {
        if (room.state === 'waiting') {
          endRoomSpectators(io, room.id, 'Permainan kembali ke lobby');
        }
        io.to(room.id).emit('room:state', room);
        broadcastPublicRooms();
      } else {
        // SV-H6: setGameType refused (not host, not in waiting state, or game
        // type invalid). Tell the client — the lobby selector is otherwise
        // silently inert on hosts trying to switch mid-game.
        socket.emit('room:error', { message: 'Tidak bisa ganti permainan sekarang' });
      }
    }));

    socket.on('chat:message', safeHandler('chat:message', socket, (data) => {
      const room = findRoomOfSocket(socket.id);
      if (!room) return;
      // M5: cap untrusted text before it enters memory or gets broadcast.
      const text = typeof data?.text === 'string' ? data.text.slice(0, 500) : '';
      if (!text) return;
      if (!allowEvent(`chat:${socket.id}`, 10, 10_000)) return;
      socket.to(room).emit('chat:received', {
        playerId: socket.id,
        nickname: nicknameOf(room, socket.id),
        text,
      });
    }));

    socket.on('reaction:send', safeHandler('reaction:send', socket, (data) => {
      const playerRoomId = findRoomOfSocket(socket.id);
      const spectatedRoomId = playerRoomId ? undefined : getSpectatedRoom(socket.id);
      const roomId = playerRoomId ?? spectatedRoomId;
      if (!roomId) return;
      // S1 (audit M-2): reactions used to be the one broadcast without a rate
      // limit — a single socket could flood the whole room with emoji.
      if (!allowEvent(`react:${socket.id}`, 10, 10_000)) return;
      const emoji = typeof data?.emoji === 'string' ? data.emoji.slice(0, 8) : '';
      if (!emoji) return;
      const nickname = playerRoomId ? nicknameOf(roomId, socket.id) : '👁️ Penonton';
      socket.to(roomId).to(spectatorChannel(roomId)).emit('reaction:received', {
        playerId: socket.id,
        nickname,
        emoji,
      });
    }));

    socket.on('disconnect', safeHandler('disconnect', socket, () => {
      // C1: claim first — a room:leave for this socket may have already run.
      // R1: NOT immediate — a mid-game disconnect enters the grace window
      // (gameService.processPlayerExit) so a blip/refresh can reclaim the
      // seat; waiting/finished rooms exit immediately as before.
      if (claimExit(socket)) processPlayerExit(io, socket.id);
      leaveSpectatingIfAny(socket);
      broadcastPublicRooms();
      // SV-H3: free per-socket rate-limiter entries eagerly rather than waiting
      // for the 60s sweep. A 10k-socket burst would otherwise hold 10k Map
      // entries until the next sweep tick.
      clearRateLimitsForSocket(socket.id);
      console.log(`[-] Player disconnected: ${socket.id}`);
    }));
  });
}

// === Helpers ===

// C1: claim this socket's exit so the later 'disconnect' (or a duplicate
// room:leave) short-circuits instead of re-running the exit path against an
// already-spliced room. Returns true on the first claim only.
function claimExit(socket: GameSocket): boolean {
  if (socket.data.exited) return false;
  socket.data.exited = true;
  return true;
}

// R1 (audit H-3): restore a seat left by a grace-window disconnect. Returns
// the room on success, null when the caller must fall through to the generic
// "not a member" ack. The pending-exit entry is the ONLY key that can restore
// a seat — it is consumed on take, so the seat of an actively connected player
// can never be hijacked by a second client claiming the same nickname.
// Renaming the id (room record, C2 index, instance.playerOrder, engine state)
// is all that's needed: every engine resolves turns from flat ids, so no
// engine logic changes.
function restoreMidGameSeat(
  io: IOServer,
  socket: GameSocket,
  pin: string,
  nickname: string,
  seatToken: string,
  beforeRebind?: () => void,
): Room | null {
  const room = findRoomByPin(pin);
  if (!room || room.state !== 'playing') return null;
  const player = room.players.find((p) => p.nickname === nickname);
  if (!player || player.isBot) return null;
  // Verify secret seat token BEFORE consuming the pending exit so a spoofed
  // request cannot burn the legitimate player's recovery window.
  if (!verifySeatToken(room.id, player.nickname, seatToken)) return null;
  const pending = takePendingExitByNickname(room.id, nickname);
  if (!pending) return null;

  beforeRebind?.();
  const oldId = pending.socketId;
  player.id = socket.id;
  if (room.hostId === oldId) {
    room.hostId = socket.id;
  }
  delete player.disconnected;
  // Old socket is gone: re-point the C2 index so findByPlayer(oldId) cannot
  // resurrect the seat (e.g. a late duplicate disconnect packet).
  rebindSocketIndex(oldId, socket.id, room.id);

  const instance = GAMES.get(room.id);
  if (instance) {
    instance.playerOrder = instance.playerOrder.map((id) => (id === oldId ? socket.id : id));
    renameEnginePlayerId(instance.gameType, instance.state, oldId, socket.id);
  }

  socket.data.nickname = nickname;
  socket.data.exited = false;
  socket.join(room.id);
  const audience = io.to(room.id).to(spectatorChannel(room.id));
  audience.emit('player:update', room.players);
  if (instance) {
    broadcastGameState(io, instance, stateForClient, {
      isPerPlayer: isPerPlayerGame(instance.gameType),
      projectSpectatorState: stateForSpectator,
    });
    const currentTurnId = computeNextTurnId(instance);
    if (currentTurnId === socket.id) {
      instance.lastActionAt = Date.now();
    }
    if (currentTurnId) {
      const timerMeta = getTurnTimerMeta(instance);
      audience.emit('game:action', {
        type: 'turn',
        nextPlayerId: currentTurnId,
        ...(timerMeta ?? {}),
      });
    }
  }
  triggerBotTurn(io, room.id);
  console.log(`[Room] Mid-game rejoin: ${nickname} restored in ${room.pin}`);
  return room;
}

// WS-E: consolidated game start / rematch validation
function validateGameStartRequirements(roomData: Room): string | null {
  if (!roomData.gameType) return 'Pilih permainan dulu';
  if (roomData.players.length < 2) return 'Minimal 2 pemain untuk memulai game';
  const engine = engines[roomData.gameType];
  if (!engine) return 'Mesin permainan tidak tersedia';
  const compositionError = validateGameComposition(roomData.gameType, roomData.players.length);
  if (compositionError) return compositionError;
  return null;
}

// WS-E: launch a fresh game instance for game:start and game:rematch
function launchGame(io: IO, roomData: Room, onLaunched?: () => void): void {
  const engine = engines[roomData.gameType!];
  if (!engine) return;

  cancelBotTurn(roomData.id);
  const playerOrder = roomData.players.map((p) => p.id);
  const instance = createInstance(engine, roomData.id, playerOrder);

  GAMES.set(roomData.id, instance);
  setRoomState(roomData.id, 'playing');

  // Notify all players and spectators
  const audience = io.to(roomData.id).to(spectatorChannel(roomData.id));
  audience.emit('room:state', roomData);
  audience.emit('game:started', roomData.gameType!);
  broadcastGameState(io, instance, stateForClient, {
    isPerPlayer: isPerPlayerGame(instance.gameType),
    projectSpectatorState: stateForSpectator,
  });

  // Notify whose turn it is
  const currentPlayerId = computeNextTurnId(instance);
  if (currentPlayerId) {
    audience.emit('game:action', {
      type: 'turn',
      nextPlayerId: currentPlayerId,
      ...(getTurnTimerMeta(instance) ?? {}),
    });
  }
  triggerBotTurn(io, roomData.id);
  onLaunched?.();
}

function findRoomOfSocket(socketId: string): string | null {
  const room = findByPlayer(socketId);
  return room?.id ?? null;
}

function nicknameOf(roomId: string, socketId: string): string {
  return getRoom(roomId)?.players.find((p) => p.id === socketId)?.nickname ?? 'Unknown';
}
