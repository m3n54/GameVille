import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveServerUrl } from '../lib/socket';
import { formatGameName, formatRoomStatus, getPublicRoomAction } from '../lib/publicRoomUtils';
import { getRoomStoreState, setRoomStoreState } from '../lib/roomStore';

describe('resolveServerUrl', () => {
  it('resolves same-origin to window origin, respects explicit URLs, and falls back to localhost:3001', () => {
    assert.equal(resolveServerUrl('same-origin', 'https://gameville.example.com'), 'https://gameville.example.com');
    assert.equal(resolveServerUrl(' same-origin ', 'https://gameville.example.com'), 'https://gameville.example.com');
    assert.equal(resolveServerUrl('same-origin', undefined), '');
    assert.equal(resolveServerUrl('https://api.example.com', 'https://app.example.com'), 'https://api.example.com');
    assert.equal(resolveServerUrl('  https://api.example.com  ', 'https://app.example.com'), 'https://api.example.com');
    assert.equal(resolveServerUrl(undefined, 'https://app.example.com'), 'http://localhost:3001');
    assert.equal(resolveServerUrl('', 'https://app.example.com'), 'http://localhost:3001');
  });
});

describe('publicRoomUtils', () => {
  it('formats Indonesian game names and room statuses', () => {
    assert.equal(formatGameName('snakes-ladders'), '🐍 Ular Tangga');
    assert.equal(formatGameName('sea-battle'), '⚓ Sea Battle');
    assert.equal(formatGameName('minesweeper'), '💣 Minesweeper');
    assert.equal(formatGameName('hangman'), '💀 Hangman');
    assert.equal(formatGameName(null), '🎮 Belum Dipilih');

    assert.equal(formatRoomStatus('waiting'), 'Menunggu');
    assert.equal(formatRoomStatus('playing'), 'Sedang Main');
    assert.equal(formatRoomStatus('finished'), 'Selesai');
  });

  it('derives public room action (join vs spectate vs none)', () => {
    assert.equal(getPublicRoomAction({ joinable: true, spectatable: false }), 'join');
    assert.equal(getPublicRoomAction({ joinable: false, spectatable: true }), 'spectate');
    assert.equal(getPublicRoomAction({ joinable: false, spectatable: false }), 'none');
  });
});

describe('roomStore spectator fields', () => {
  it('initializes and updates spectator state cleanly', () => {
    const initial = getRoomStoreState();
    assert.equal(initial.isSpectator, false);
    assert.equal(initial.spectatorCount, 0);
    assert.equal(initial.spectateEndedReason, null);

    setRoomStoreState({ isSpectator: true, spectatorCount: 3, spectateEndedReason: null });
    assert.equal(getRoomStoreState().isSpectator, true);
    assert.equal(getRoomStoreState().spectatorCount, 3);

    setRoomStoreState({ spectateEndedReason: 'Ruang dijadikan privat oleh host' });
    assert.equal(getRoomStoreState().spectateEndedReason, 'Ruang dijadikan privat oleh host');

    setRoomStoreState({ isSpectator: false, spectatorCount: 0, spectateEndedReason: null });
    assert.equal(getRoomStoreState().isSpectator, false);
    assert.equal(getRoomStoreState().spectatorCount, 0);
    assert.equal(getRoomStoreState().spectateEndedReason, null);
  });
});
