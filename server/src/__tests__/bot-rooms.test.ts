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

    joinRoom(room.pin, { nickname: 'Guest', color: '#4ECDC4', emoji: '🐱' }, 'guest-1');
    const nonHostRemove = removeBotFromRoom('guest-1', added.bot.id);
    expect(nonHostRemove.ok).toBe(false);

    const removeHuman = removeBotFromRoom('host-1', 'host-1');
    expect(removeHuman.ok).toBe(false);

    const removed = removeBotFromRoom('host-1', added.bot.id);
    expect(removed.ok).toBe(true);
    expect(room.players).toHaveLength(2);
    expect(room.players.some((p) => p.id === added.bot.id)).toBe(false);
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

    room.state = 'finished';
    setGameType('host-1', 'hangman');
    expect(bot?.isReady).toBe(true);
    expect(host?.isReady).toBe(false);
  });

  it('avoids nickname collision when human uses a default bot name', () => {
    makeRoom('host-1', 'Bot Budi');
    const added = addBotToRoom('host-1');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.bot.nickname.toLowerCase()).not.toBe('bot budi');
  });
});
