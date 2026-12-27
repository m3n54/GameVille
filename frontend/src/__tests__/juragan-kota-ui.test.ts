import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTurnActionTimerUpdate, resolveTurnPlayerId } from '../lib/turnUtils';
import { formatGameName } from '../lib/publicRoomUtils';
import { getMaxPlayersForGame } from '../lib/botUtils';
import {
  ALL_DISTRICTS,
  DISTRICT_META,
  CARD_ACTION_META,
  isDistrictComplete,
  calcDistrictRent,
  countCompleteSets,
  calcBankTotal,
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
  it('formats game name, max players, and district/card metadata for juragan-kota', () => {
    assert.equal(formatGameName('juragan-kota'), '🏙️ Juragan Kota');
    assert.equal(getMaxPlayersForGame('juragan-kota'), 4);
    assert.equal(ALL_DISTRICTS.length, 8);
    assert.equal(Object.keys(DISTRICT_META).length, 8);
    assert.equal(Object.keys(CARD_ACTION_META).length, 13);
  });

  it('resolves turn player id for play, discard, actionPending, tolakChain, and finished', () => {
    assert.equal(resolveTurnPlayerId('juragan-kota', makeView({ currentTurn: 1 })), 'p2');
    assert.equal(
      resolveTurnPlayerId('juragan-kota', makeView({ currentTurn: 0, phase: 'discard' })),
      'p1',
    );

    const pendingPay = makeView({
      phase: 'actionPending',
      pendingAction: {
        kind: 'pay',
        cardName: 'Tagih Utang',
        sourcePlayerId: 'p1',
        targetPlayerIds: ['p2'],
        respondedPlayerIds: [],
        amount: 5,
      },
    });
    assert.equal(getWaitingResponderId(pendingPay), 'p2');
    assert.equal(resolveTurnPlayerId('juragan-kota', pendingPay), 'p2');

    const multiTarget = makeView({
      players: [
        { id: 'p1', handCount: 2, hand: [], bank: [], properties: [] },
        { id: 'p2', handCount: 2, bank: [], properties: [] },
        { id: 'p3', handCount: 2, bank: [], properties: [] },
      ],
      phase: 'actionPending',
      pendingAction: {
        kind: 'pay',
        cardName: 'Traktir Semua',
        sourcePlayerId: 'p1',
        targetPlayerIds: ['p2', 'p3'],
        respondedPlayerIds: ['p2'],
        amount: 2,
      },
    });
    assert.equal(getWaitingResponderId(multiTarget), 'p3');
    assert.equal(resolveTurnPlayerId('juragan-kota', multiTarget), 'p3');

    const chainView = makeView({
      phase: 'actionPending',
      pendingAction: {
        kind: 'sita',
        cardName: 'Sita Aset',
        sourcePlayerId: 'p1',
        targetPlayerIds: ['p2'],
        respondedPlayerIds: [],
        tolakChain: { initiatorTargetId: 'p2', responderId: 'p1', depth: 1 },
      },
    });
    assert.equal(getWaitingResponderId(chainView), 'p1');
    assert.equal(resolveTurnPlayerId('juragan-kota', chainView), 'p1');

    assert.equal(resolveTurnPlayerId('juragan-kota', makeView({ winner: 'p1' })), null);
    assert.equal(resolveTurnPlayerId('juragan-kota', makeView({ phase: 'finished' })), null);
    assert.equal(getWaitingResponderId(makeView({ winner: 'p1' })), null);
  });

  it('computes district rent, completion, distinct set counts, bank totals, and play modes', () => {
    const kopiEmpty = { color: 'kopi' as const, cards: [] };
    assert.equal(isDistrictComplete(kopiEmpty), false);
    assert.equal(calcDistrictRent(kopiEmpty), 0);

    const kopiPartial = {
      color: 'kopi' as const,
      cards: [
        { id: 'k1', type: 'property' as const, name: 'Kedai Kopi', value: 1, colors: ['kopi' as const] },
      ],
    };
    assert.equal(isDistrictComplete(kopiPartial), false);
    assert.equal(calcDistrictRent(kopiPartial), 1);

    const kopiFull = {
      color: 'kopi' as const,
      cards: [
        { id: 'k1', type: 'property' as const, name: 'Kedai Kopi', value: 1, colors: ['kopi' as const] },
        { id: 'k2', type: 'property' as const, name: 'Warung Pojok', value: 1, colors: ['kopi' as const] },
      ],
    };
    assert.equal(isDistrictComplete(kopiFull), true);
    assert.equal(calcDistrictRent(kopiFull), 2);

    const bisnisFull = {
      color: 'bisnis' as const,
      cards: [
        { id: 'b1', type: 'property' as const, name: 'Menara Sudirman', value: 4, colors: ['bisnis' as const] },
        { id: 'b2', type: 'property' as const, name: 'Alun-Alun Utama', value: 4, colors: ['bisnis' as const] },
      ],
    };
    assert.equal(isDistrictComplete(bisnisFull), true);
    assert.equal(calcDistrictRent(bisnisFull), 8);

    // Two complete sets of the same color still count as 1 distinct complete district color
    assert.equal(countCompleteSets([kopiFull, kopiFull, kopiPartial, bisnisFull]), 2);

    assert.equal(
      calcBankTotal([
        { id: 'm1', type: 'money', name: '2M', value: 2 },
        { id: 'm2', type: 'money', name: '5M', value: 5 },
      ]),
      7,
    );

    assert.deepEqual(
      getCardPlayModes({ id: 'm1', type: 'money', name: '2M', value: 2 }),
      { canBank: true, canProperty: false, canAction: false },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'p1', type: 'property', name: 'Kedai Kopi', value: 1, colors: ['kopi'] }),
      { canBank: false, canProperty: true, canAction: false },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'w1', type: 'wildcard', name: 'Distrik Pelangi', value: 0, colors: ['kopi', 'bisnis'] }),
      { canBank: false, canProperty: true, canAction: false },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'w2', type: 'wildcard', name: 'Distrik Ganda: Kopi/Pasar', value: 1, colors: ['kopi', 'pasar'] }),
      { canBank: false, canProperty: true, canAction: false },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'a1', type: 'tagih', name: 'Tagih Utang', value: 3 }),
      { canBank: true, canProperty: false, canAction: true },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 'r1', type: 'rentWild', name: 'Sewa Semua Distrik', value: 3 }),
      { canBank: true, canProperty: false, canAction: true },
    );
    assert.deepEqual(
      getCardPlayModes({ id: 't1', type: 'tolak', name: 'Tolak Mentah!', value: 4 }),
      { canBank: true, canProperty: false, canAction: false },
    );
  });

  it('refreshes timer metadata on jkUpdate alongside turn and revealResult actions', () => {
    assert.deepEqual(
      resolveTurnActionTimerUpdate({
        type: 'turn',
        nextPlayerId: 'p2',
        turnDurationMs: 90_000,
        turnRemainingMs: 89_500,
      }),
      {
        hasLiveTurn: true,
        updateTurnPlayerId: true,
        turnPlayerId: 'p2',
        durationMs: 90_000,
        applyRemaining: true,
        remainingMs: 89_500,
      },
    );

    assert.deepEqual(
      resolveTurnActionTimerUpdate({
        type: 'revealResult',
        turnDurationMs: 90_000,
        turnRemainingMs: 88_000,
      }),
      {
        hasLiveTurn: true,
        updateTurnPlayerId: false,
        turnPlayerId: null,
        durationMs: 90_000,
        applyRemaining: true,
        remainingMs: 88_000,
      },
    );

    assert.deepEqual(
      resolveTurnActionTimerUpdate({
        type: 'jkUpdate',
        kind: 'play',
        turnDurationMs: 90_000,
        turnRemainingMs: 90_000,
      }),
      {
        hasLiveTurn: true,
        updateTurnPlayerId: false,
        turnPlayerId: null,
        durationMs: 90_000,
        applyRemaining: true,
        remainingMs: 90_000,
      },
    );

    assert.deepEqual(
      resolveTurnActionTimerUpdate({
        type: 'jkUpdate',
        turnDurationMs: -100,
        turnRemainingMs: undefined,
      }),
      {
        hasLiveTurn: false,
        updateTurnPlayerId: false,
        turnPlayerId: null,
        durationMs: null,
        applyRemaining: false,
        remainingMs: null,
      },
    );

    assert.equal(resolveTurnActionTimerUpdate({ type: 'turnTimeout', who: 'p1' }), null);
    assert.equal(resolveTurnActionTimerUpdate(null), null);
  });
});
