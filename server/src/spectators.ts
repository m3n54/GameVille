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
  if ((SPECTATORS_BY_ROOM.get(roomId)?.size ?? 0) >= MAX_SPECTATORS_PER_ROOM) {
    return { ok: false, error: `Penonton sudah penuh (maksimal ${MAX_SPECTATORS_PER_ROOM})` };
  }
  if (existing) {
    removeSpectator(socketId);
  }
  let set = SPECTATORS_BY_ROOM.get(roomId);
  if (!set) {
    set = new Set();
    SPECTATORS_BY_ROOM.set(roomId, set);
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
