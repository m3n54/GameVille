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

  it('marks finished public rooms as neither joinable nor spectatable', () => {
    const pubFinished = createRoom({ name: 'Finished', nickname: 'H1', color: '#FF6B6B', emoji: '🦊' }, 'h1');
    createdRoomIds.push(pubFinished.id);
    setRoomVisibility('h1', true);
    setRoomState(pubFinished.id, 'finished');

    const listed = listPublicRooms(() => 0);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.state).toBe('finished');
    expect(listed[0]?.joinable).toBe(false);
    expect(listed[0]?.spectatable).toBe(false);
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

  it('does not evict a spectator from their current room when switching to a full target room fails', () => {
    const currentRoom = 'room-spec-current';
    const fullRoom = 'room-spec-full';

    expect(addSpectator(currentRoom, 'spec-mover')).toEqual({ ok: true, count: 1 });
    for (let i = 0; i < MAX_SPECTATORS_PER_ROOM; i++) {
      expect(addSpectator(fullRoom, `full-${i}`).ok).toBe(true);
    }

    const rejected = addSpectator(fullRoom, 'spec-mover');
    expect(rejected.ok).toBe(false);
    expect(getSpectatedRoom('spec-mover')).toBe(currentRoom);
    expect(getSpectatorCount(currentRoom)).toBe(1);
    expect(getSpectatorCount(fullRoom)).toBe(MAX_SPECTATORS_PER_ROOM);

    clearRoomSpectators(currentRoom);
    clearRoomSpectators(fullRoom);
  });
});
