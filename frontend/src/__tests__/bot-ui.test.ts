import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getMaxPlayersForGame, canAddBot } from '../lib/botUtils';
import type { Player } from '../types';

const makePlayer = (id: string, isBot = false): Player => ({
  id,
  nickname: isBot ? `Bot ${id}` : `User ${id}`,
  color: '#FF6B6B',
  emoji: isBot ? '🤖' : '🦊',
  isHost: !isBot && id === 'p1',
  isReady: isBot,
  joinedAt: 0,
  isBot,
});

describe('getMaxPlayersForGame', () => {
  it('returns 2 for sea-battle and 4 for other games or null', () => {
    assert.equal(getMaxPlayersForGame('sea-battle'), 2);
    assert.equal(getMaxPlayersForGame('snakes-ladders'), 4);
    assert.equal(getMaxPlayersForGame('hangman'), 4);
    assert.equal(getMaxPlayersForGame('minesweeper'), 4);
    assert.equal(getMaxPlayersForGame(null), 4);
  });
});

describe('canAddBot', () => {
  it('allows host in waiting room when below max players', () => {
    const one = [makePlayer('p1')];
    assert.equal(canAddBot(one, 'sea-battle', true, 'waiting'), true);
    assert.equal(canAddBot(one, 'snakes-ladders', true, 'waiting'), true);
  });

  it('disallows non-host, non-waiting rooms, or full rooms', () => {
    const one = [makePlayer('p1')];
    const two = [makePlayer('p1'), makePlayer('b1', true)];
    const four = [makePlayer('p1'), makePlayer('b1', true), makePlayer('b2', true), makePlayer('b3', true)];

    assert.equal(canAddBot(one, 'snakes-ladders', false, 'waiting'), false);
    assert.equal(canAddBot(one, 'snakes-ladders', true, 'playing'), false);
    assert.equal(canAddBot(one, 'snakes-ladders', true, 'finished'), false);
    assert.equal(canAddBot(two, 'sea-battle', true, 'waiting'), false);
    assert.equal(canAddBot(two, 'snakes-ladders', true, 'waiting'), true);
    assert.equal(canAddBot(four, 'snakes-ladders', true, 'waiting'), false);
  });
});
