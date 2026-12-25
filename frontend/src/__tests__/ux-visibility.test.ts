import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveTurnPlayerId,
  getCountdownDisplay,
  formatPlayerLabel,
  formatTimeoutMessage,
} from '../lib/turnUtils';
import { copyTextToClipboard } from '../lib/clipboard';

describe('resolveTurnPlayerId', () => {
  it('returns null for missing gameType, non-object state, or finished games (winner != null)', () => {
    assert.equal(resolveTurnPlayerId(null, { currentTurn: 0 }), null);
    assert.equal(resolveTurnPlayerId('snakes-ladders', null), null);
    assert.equal(resolveTurnPlayerId('snakes-ladders', 'invalid'), null);
    assert.equal(
      resolveTurnPlayerId('snakes-ladders', {
        players: [{ id: 'p1', position: 0, color: '#fff' }],
        currentTurn: 0,
        winner: 'p1',
      }),
      null,
    );
    assert.equal(
      resolveTurnPlayerId('hangman', {
        phase: 'playing',
        playerOrder: ['p1'],
        currentTurn: 0,
        winner: 'team',
      }),
      null,
    );
  });

  it('resolves snakes-ladders current player id or null when out of bounds', () => {
    const state = {
      players: [
        { id: 'p1', position: 3, color: '#ef4444' },
        { id: 'p2', position: 7, color: '#3b82f6' },
      ],
      currentTurn: 1,
      winner: null,
    };
    assert.equal(resolveTurnPlayerId('snakes-ladders', state), 'p2');
    assert.equal(
      resolveTurnPlayerId('snakes-ladders', { ...state, currentTurn: 5 }),
      null,
    );
  });

  it('resolves minesweeper only during playing phase', () => {
    const base = {
      phase: 'config',
      playerOrder: ['p1', 'p2'],
      currentTurn: 0,
      winner: null,
    };
    assert.equal(resolveTurnPlayerId('minesweeper', base), null);
    assert.equal(
      resolveTurnPlayerId('minesweeper', { ...base, phase: 'playing', currentTurn: 1 }),
      'p2',
    );
  });

  it('resolves hangman only during playing phase', () => {
    const base = {
      phase: 'config',
      playerOrder: ['p1', 'p2'],
      currentTurn: 0,
      winner: null,
    };
    assert.equal(resolveTurnPlayerId('hangman', base), null);
    assert.equal(
      resolveTurnPlayerId('hangman', { ...base, phase: 'playing', currentTurn: 0 }),
      'p1',
    );
  });

  it('resolves sea-battle only during playing phase with non-empty currentTurn', () => {
    assert.equal(
      resolveTurnPlayerId('sea-battle', {
        phase: 'setup',
        currentTurn: 'p1',
        winner: null,
      }),
      null,
    );
    assert.equal(
      resolveTurnPlayerId('sea-battle', {
        phase: 'playing',
        currentTurn: '',
        winner: null,
      }),
      null,
    );
    assert.equal(
      resolveTurnPlayerId('sea-battle', {
        phase: 'playing',
        currentTurn: 'p2',
        winner: null,
      }),
      'p2',
    );
  });
});

describe('getCountdownDisplay', () => {
  it('ceil-rounds remainingMs to seconds and classifies urgency thresholds', () => {
    assert.deepEqual(getCountdownDisplay(45_200), { seconds: 46, urgency: 'normal' });
    assert.deepEqual(getCountdownDisplay(20_001), { seconds: 21, urgency: 'normal' });
    assert.deepEqual(getCountdownDisplay(20_000), { seconds: 20, urgency: 'warning' });
    assert.deepEqual(getCountdownDisplay(10_001), { seconds: 11, urgency: 'warning' });
    assert.deepEqual(getCountdownDisplay(10_000), { seconds: 10, urgency: 'critical' });
    assert.deepEqual(getCountdownDisplay(0), { seconds: 0, urgency: 'critical' });
    assert.deepEqual(getCountdownDisplay(-500), { seconds: 0, urgency: 'critical' });
  });
});

describe('formatPlayerLabel and formatTimeoutMessage', () => {
  it('formats player label with emoji and nickname or falls back safely', () => {
    assert.equal(
      formatPlayerLabel({ emoji: '🦊', nickname: 'Menza' }),
      '🦊 Menza',
    );
    assert.equal(formatPlayerLabel(undefined), 'Pemain');
    assert.equal(formatPlayerLabel(undefined, 'Tamu'), 'Tamu');
  });

  it('formats Indonesian timeout messages for roll and pass actions', () => {
    const player = { emoji: '🦊', nickname: 'Menza' };
    assert.equal(
      formatTimeoutMessage(player, 'roll'),
      '⏰ Waktu 🦊 Menza habis — dadu dilempar otomatis!',
    );
    assert.equal(
      formatTimeoutMessage(player, 'pass'),
      '⏰ Waktu 🦊 Menza habis — giliran dilewati!',
    );
    assert.equal(
      formatTimeoutMessage(undefined, 'pass'),
      '⏰ Waktu Pemain habis — giliran dilewati!',
    );
  });
});

describe('copyTextToClipboard', () => {
  it('returns false safely in Node environment without navigator.clipboard or document', async () => {
    const ok = await copyTextToClipboard('123456');
    assert.equal(ok, false);
  });
});
