import { describe, it, expect } from 'vitest';
import { JuraganKotaEngine } from '../games/juragan-kota';
import { ALL_DISTRICTS, createJuraganDeck } from '../games/juragan-kota/deck';
import {
  countCompleteDistinctSets,
  getActiveResponderId,
  type JuraganKotaState,
} from '../games/juragan-kota/rules';
import type { DistrictColor, JuraganCard } from '../types';

function makeCard(overrides: Partial<JuraganCard> & { id: string; type: JuraganCard['type'] }): JuraganCard {
  return {
    name: overrides.name ?? overrides.id,
    value: overrides.value ?? 1,
    ...overrides,
  };
}

function makeProp(id: string, color: DistrictColor, value = 2): JuraganCard {
  return { id, type: 'property', name: id, value, colors: [color] };
}

function makeWild(id: string, colors: DistrictColor[], value = 2): JuraganCard {
  return { id, type: 'wildcard', name: id, value, colors };
}

function makeControlledState(playerIds: string[] = ['p1', 'p2']): JuraganKotaState {
  const deck = createJuraganDeck();
  return {
    players: playerIds.map((id) => ({ id, hand: [], bank: [], properties: [] })),
    deck,
    discardPile: [],
    currentTurn: 0,
    cardsPlayed: 0,
    phase: 'play',
    rentMultiplier: 1,
    pendingAction: null,
    winner: null,
    lastLog: 'init',
  };
}

describe('JuraganKotaEngine', () => {
  const engine = new JuraganKotaEngine();

  describe('1. Initial deal & turn-start draws', () => {
    it('deals 5 cards to each player and immediately draws 2 opening cards for player 0', () => {
      const state = engine.createInitialState(['p1', 'p2', 'p3']);
      expect(state.players).toHaveLength(3);
      expect(state.players[0]!.hand).toHaveLength(7);
      expect(state.players[1]!.hand).toHaveLength(5);
      expect(state.players[2]!.hand).toHaveLength(5);
      // 80 - (5*3 + 2) = 63
      expect(state.deck).toHaveLength(63);
      expect(state.discardPile).toHaveLength(0);
      expect(state.currentTurn).toBe(0);
      expect(state.cardsPlayed).toBe(0);
      expect(state.phase).toBe('play');
      expect(state.rentMultiplier).toBe(1);
      expect(state.pendingAction).toBeNull();
      expect(state.winner).toBeNull();
    });

    it('draws 2 cards normally on next turn, or 5 cards when next player hand is empty', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'm1', type: 'money', value: 1 })];
      state.players[1]!.hand = []; // empty hand -> should draw 5

      const res1 = engine.handleAction(state, 'p1', { type: 'jk:endTurn' });
      expect(res1.newState.currentTurn).toBe(1);
      expect(res1.newState.players[1]!.hand).toHaveLength(5);
      expect(res1.events.some((e) => e.type === 'jkUpdate')).toBe(true);
      expect(res1.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p2')).toBe(true);

      // P2 ends turn -> P1 has 1 card -> draws 2 -> total 3
      const res2 = engine.handleAction(res1.newState, 'p2', { type: 'jk:endTurn' });
      expect(res2.newState.currentTurn).toBe(0);
      expect(res2.newState.players[0]!.hand).toHaveLength(3);
    });
  });

  describe('2. Play bank, play property, and free wildcard movement', () => {
    it('jk:playBank accepts money, action, and rent cards, and rejects property/wildcard/0M cards', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [
        makeCard({ id: 'm1', type: 'money', value: 2 }),
        makeCard({ id: 'a1', type: 'tolak', value: 4 }),
        makeProp('pr1', 'kopi', 1),
        makeWild('w1', ['kopi', 'pasar'], 1),
        makeWild('w0', [...ALL_DISTRICTS], 0),
      ];

      // Reject property
      const badProp = engine.handleAction(state, 'p1', { type: 'jk:playBank', payload: { cardId: 'pr1' } });
      expect(badProp.events[0]?.type).toBe('error');
      expect(state.cardsPlayed).toBe(0);

      // Reject wildcard
      const badWild = engine.handleAction(state, 'p1', { type: 'jk:playBank', payload: { cardId: 'w1' } });
      expect(badWild.events[0]?.type).toBe('error');

      // Reject 0M
      const badZero = engine.handleAction(state, 'p1', { type: 'jk:playBank', payload: { cardId: 'w0' } });
      expect(badZero.events[0]?.type).toBe('error');

      // Accept money
      const okMoney = engine.handleAction(state, 'p1', { type: 'jk:playBank', payload: { cardId: 'm1' } });
      expect(okMoney.newState.players[0]!.bank.map((c) => c.id)).toEqual(['m1']);
      expect(okMoney.newState.cardsPlayed).toBe(1);

      // Accept action (tolak) as bank
      const okAction = engine.handleAction(okMoney.newState, 'p1', { type: 'jk:playBank', payload: { cardId: 'a1' } });
      expect(okAction.newState.players[0]!.bank.map((c) => c.id)).toEqual(['m1', 'a1']);
      expect(okAction.newState.cardsPlayed).toBe(2);
    });

    it('jk:playProperty validates colors and jk:moveWildcard is free and validates target color', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [
        makeProp('k1', 'kopi', 1),
        makeWild('w1', ['kopi', 'pasar'], 1),
      ];

      // Reject wrong color for property
      const badColor = engine.handleAction(state, 'p1', {
        type: 'jk:playProperty',
        payload: { cardId: 'k1', color: 'bisnis' },
      });
      expect(badColor.events[0]?.type).toBe('error');

      // Place wildcard on kopi
      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playProperty',
        payload: { cardId: 'w1', color: 'kopi' },
      });
      expect(r1.newState.cardsPlayed).toBe(1);
      expect(r1.newState.players[0]!.properties).toHaveLength(1);
      expect(r1.newState.players[0]!.properties[0]!.color).toBe('kopi');

      // Reject moving wildcard to disallowed color
      const badMove = engine.handleAction(r1.newState, 'p1', {
        type: 'jk:moveWildcard',
        payload: { cardId: 'w1', toColor: 'bisnis' },
      });
      expect(badMove.events[0]?.type).toBe('error');

      // Reject moving wildcard to same color
      const sameMove = engine.handleAction(r1.newState, 'p1', {
        type: 'jk:moveWildcard',
        payload: { cardId: 'w1', toColor: 'kopi' },
      });
      expect(sameMove.events[0]?.type).toBe('error');

      // Valid wildcard move to pasar -> free (cardsPlayed stays 1), old empty kopi set removed
      const okMove = engine.handleAction(r1.newState, 'p1', {
        type: 'jk:moveWildcard',
        payload: { cardId: 'w1', toColor: 'pasar' },
      });
      expect(okMove.events[0]?.type).toBe('jkUpdate');
      expect(okMove.newState.cardsPlayed).toBe(1);
      expect(okMove.newState.players[0]!.properties).toHaveLength(1);
      expect(okMove.newState.players[0]!.properties[0]!.color).toBe('pasar');

      // Reject moving non-wildcard property
      const r2 = engine.handleAction(okMove.newState, 'p1', {
        type: 'jk:playProperty',
        payload: { cardId: 'k1', color: 'kopi' },
      });
      const badNonWild = engine.handleAction(r2.newState, 'p1', {
        type: 'jk:moveWildcard',
        payload: { cardId: 'k1', toColor: 'pasar' },
      });
      expect(badNonWild.events[0]?.type).toBe('error');
    });

    it('rejects out-of-turn play actions', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[1]!.hand = [makeCard({ id: 'm1', type: 'money', value: 1 })];
      const res = engine.handleAction(state, 'p2', { type: 'jk:playBank', payload: { cardId: 'm1' } });
      expect(res.events[0]?.type).toBe('error');
    });
  });

  describe('3. Max 3 plays/turn auto-end or discard phase', () => {
    it('auto-advances turn immediately on 3rd play when hand <= 7', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [
        makeCard({ id: 'm1', type: 'money', value: 1 }),
        makeCard({ id: 'm2', type: 'money', value: 1 }),
        makeCard({ id: 'm3', type: 'money', value: 1 }),
      ];
      state.players[1]!.hand = [makeCard({ id: 'x1', type: 'money', value: 1 })];

      let s = engine.handleAction(state, 'p1', { type: 'jk:playBank', payload: { cardId: 'm1' } }).newState;
      s = engine.handleAction(s, 'p1', { type: 'jk:playBank', payload: { cardId: 'm2' } }).newState;
      expect(s.currentTurn).toBe(0);
      expect(s.cardsPlayed).toBe(2);

      const third = engine.handleAction(s, 'p1', { type: 'jk:playBank', payload: { cardId: 'm3' } });
      expect(third.newState.currentTurn).toBe(1);
      expect(third.newState.cardsPlayed).toBe(0);
      expect(third.newState.phase).toBe('play');
      expect(third.newState.players[1]!.hand).toHaveLength(3);
      expect(third.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p2')).toBe(true);
    });

    it('enters discard phase on 3rd play when hand > 7, then advances after jk:discard', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = Array.from({ length: 11 }, (_, i) =>
        makeCard({ id: `m${i}`, type: 'money', value: 1 }),
      );
      state.players[1]!.hand = [makeCard({ id: 'x1', type: 'money', value: 1 })];

      let s = engine.handleAction(state, 'p1', { type: 'jk:playBank', payload: { cardId: 'm0' } }).newState;
      s = engine.handleAction(s, 'p1', { type: 'jk:playBank', payload: { cardId: 'm1' } }).newState;
      const third = engine.handleAction(s, 'p1', { type: 'jk:playBank', payload: { cardId: 'm2' } });

      // 11 - 3 = 8 cards > 7 -> discard phase!
      expect(third.newState.phase).toBe('discard');
      expect(third.newState.currentTurn).toBe(0);
      expect(third.newState.players[0]!.hand).toHaveLength(8);

      // Cannot play more cards in discard phase
      const badPlay = engine.handleAction(third.newState, 'p1', {
        type: 'jk:playBank',
        payload: { cardId: 'm3' },
      });
      expect(badPlay.events[0]?.type).toBe('error');

      // Discard 1 card -> hand becomes 7 -> advances turn to p2
      const disc = engine.handleAction(third.newState, 'p1', {
        type: 'jk:discard',
        payload: { cardIds: ['m3'] },
      });
      expect(disc.newState.phase).toBe('play');
      expect(disc.newState.currentTurn).toBe(1);
      expect(disc.newState.players[0]!.hand).toHaveLength(7);
      expect(disc.newState.discardPile.some((c) => c.id === 'm3')).toBe(true);
      expect(disc.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p2')).toBe(true);
    });
  });

  describe('4. draw2, doubleRent, rentDual, rentWild, and tolak playAction rejection', () => {
    it('rejects playing tolak directly via jk:playAction', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 't1', type: 'tolak', value: 4 })];
      const res = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 't1' },
      });
      expect(res.events[0]?.type).toBe('error');
    });

    it('draw2 discards itself and draws 2 cards', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'd2', type: 'draw2', value: 1 })];
      const res = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'd2' },
      });
      expect(res.newState.players[0]!.hand).toHaveLength(2);
      expect(res.newState.discardPile.map((c) => c.id)).toContain('d2');
      expect(res.newState.cardsPlayed).toBe(1);
    });

    it('doubleRent doubles rentDual for all opponents and resets multiplier afterwards', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.properties = [{ color: 'kopi', cards: [makeProp('k1', 'kopi', 1), makeProp('k2', 'kopi', 1)] }]; // rent = 2
      state.players[0]!.hand = [
        makeCard({ id: 'dr1', type: 'doubleRent', value: 1 }),
        makeCard({ id: 'rd1', type: 'rentDual', value: 1, colors: ['kopi', 'pasar'] }),
      ];

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'dr1' },
      });
      expect(r1.newState.rentMultiplier).toBe(2);

      // Rent on color actor does not own fails
      const badRent = engine.handleAction(r1.newState, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'rd1', color: 'pasar' },
      });
      expect(badRent.events[0]?.type).toBe('error');

      // Valid rentDual on kopi -> amount = 2 * 2 = 4, targets = ['p2', 'p3'], multiplier resets to 1
      const r2 = engine.handleAction(r1.newState, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'rd1', color: 'kopi' },
      });
      expect(r2.newState.rentMultiplier).toBe(1);
      expect(r2.newState.phase).toBe('actionPending');
      expect(r2.newState.pendingAction).toMatchObject({
        kind: 'pay',
        sourcePlayerId: 'p1',
        targetPlayerIds: ['p2', 'p3'],
        respondedPlayerIds: [],
        amount: 4,
      });
      expect(r2.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p2')).toBe(true);
    });

    it('rentWild targets 1 opponent and resets doubleRent multiplier on turn end if unused', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.properties = [{ color: 'bisnis', cards: [makeProp('b1', 'bisnis', 4)] }]; // rent = 3
      state.players[0]!.hand = [
        makeCard({ id: 'rw1', type: 'rentWild', value: 3, colors: [...ALL_DISTRICTS] }),
        makeCard({ id: 'dr1', type: 'doubleRent', value: 1 }),
      ];

      // Missing targetPlayerId fails
      const badTarget = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'rw1', color: 'bisnis' },
      });
      expect(badTarget.events[0]?.type).toBe('error');

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'rw1', color: 'bisnis', targetPlayerId: 'p3' },
      });
      expect(r1.newState.pendingAction?.targetPlayerIds).toEqual(['p3']);
      expect(r1.newState.pendingAction?.amount).toBe(3);

      // P3 pays empty (has no assets) -> back to p1
      const r2 = engine.handleAction(r1.newState, 'p3', {
        type: 'jk:respondPay',
        payload: { cardIds: [] },
      });
      expect(r2.newState.phase).toBe('play');
      expect(r2.newState.pendingAction).toBeNull();

      // Play doubleRent then end turn -> rentMultiplier resets to 1
      const r3 = engine.handleAction(r2.newState, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'dr1' },
      });
      expect(r3.newState.rentMultiplier).toBe(2);
      const r4 = engine.handleAction(r3.newState, 'p1', { type: 'jk:endTurn' });
      expect(r4.newState.rentMultiplier).toBe(1);
    });
  });

  describe('5. traktir, tagih, and payment transfers', () => {
    it('traktir charges all opponents 2M; empty assets succeed, underpayment rejected, mixed assets transfer properly', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.hand = [makeCard({ id: 'tr1', type: 'traktir', value: 2 })];
      // P2 has 1M money + 1M property (total 2M)
      state.players[1]!.bank = [makeCard({ id: 'p2m', type: 'money', value: 1 })];
      state.players[1]!.properties = [{ color: 'kopi', cards: [makeProp('p2k', 'kopi', 1)] }];
      // P3 has no assets

      const r1 = engine.handleAction(state, 'p1', { type: 'jk:playAction', payload: { cardId: 'tr1' } });
      expect(r1.newState.pendingAction?.amount).toBe(2);
      expect(r1.newState.pendingAction?.targetPlayerIds).toEqual(['p2', 'p3']);

      // Underpayment when assets remain is rejected
      const underpay = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p2m'] },
      });
      expect(underpay.events[0]?.type).toBe('error');

      // Duplicate cardIds rejected
      const dupPay = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p2m', 'p2m'] },
      });
      expect(dupPay.events[0]?.type).toBe('error');

      // P2 pays 1M bank + 1M property -> bank card goes to P1 bank, property goes to P1 properties
      const r2 = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p2m', 'p2k'] },
      });
      expect(r2.newState.players[0]!.bank.map((c) => c.id)).toEqual(['p2m']);
      expect(r2.newState.players[0]!.properties[0]?.cards.map((c) => c.id)).toEqual(['p2k']);
      expect(r2.newState.players[1]!.bank).toHaveLength(0);
      expect(r2.newState.players[1]!.properties).toHaveLength(0);
      expect(r2.newState.phase).toBe('actionPending');
      expect(r2.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p3')).toBe(true);

      // P3 pays with [] (no assets) -> succeeds, pendingAction clears, turn returns to P1
      const r3 = engine.handleAction(r2.newState, 'p3', {
        type: 'jk:respondPay',
        payload: { cardIds: [] },
      });
      expect(r3.newState.phase).toBe('play');
      expect(r3.newState.pendingAction).toBeNull();
      expect(r3.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p1')).toBe(true);
    });

    it('tagih charges 1 target 5M and accepts paying all remaining assets when total < 5M', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'tg1', type: 'tagih', value: 3 })];
      state.players[1]!.bank = [makeCard({ id: 'p2m', type: 'money', value: 2 })];

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tg1', targetPlayerId: 'p2' },
      });
      expect(r1.newState.pendingAction?.amount).toBe(5);

      const r2 = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p2m'] },
      });
      expect(r2.newState.phase).toBe('play');
      expect(r2.newState.players[0]!.bank.map((c) => c.id)).toEqual(['p2m']);
      expect(r2.newState.players[1]!.bank).toHaveLength(0);
    });
  });

  describe('6. sita, tukar, and ambilAlih', () => {
    it('sita steals incomplete property and rejects complete sets', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 's1', type: 'sita', value: 3 })];
      state.players[1]!.properties = [
        { color: 'kopi', cards: [makeProp('k1', 'kopi', 1), makeProp('k2', 'kopi', 1)] }, // complete
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1)] }, // incomplete
      ];

      const badComplete = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 's1', targetPlayerId: 'p2', targetCardId: 'k1' },
      });
      expect(badComplete.events[0]?.type).toBe('error');

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 's1', targetPlayerId: 'p2', targetCardId: 'pa1' },
      });
      expect(r1.newState.phase).toBe('actionPending');
      expect(r1.newState.pendingAction?.kind).toBe('sita');

      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'jk:respondAccept' });
      expect(r2.newState.phase).toBe('play');
      expect(r2.newState.players[0]!.properties[0]?.cards.map((c) => c.id)).toEqual(['pa1']);
      expect(r2.newState.players[1]!.properties.some((s) => s.color === 'pasar')).toBe(false);
    });

    it('tukar swaps incomplete properties between actor and target and rejects complete sets', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'tk1', type: 'tukar', value: 3 })];
      state.players[0]!.properties = [{ color: 'kopi', cards: [makeProp('k1', 'kopi', 1)] }];
      state.players[1]!.properties = [
        { color: 'bisnis', cards: [makeProp('b1', 'bisnis', 4)] },
        { color: 'hiburan', cards: [makeProp('h1', 'hiburan', 2), makeProp('h2', 'hiburan', 2), makeProp('h3', 'hiburan', 2)] },
      ];

      // Reject targeting complete set
      const badTarget = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tk1', myCardId: 'k1', targetPlayerId: 'p2', targetCardId: 'h1' },
      });
      expect(badTarget.events[0]?.type).toBe('error');

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tk1', myCardId: 'k1', targetPlayerId: 'p2', targetCardId: 'b1' },
      });
      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'jk:respondAccept' });
      expect(r2.newState.players[0]!.properties[0]?.cards.map((c) => c.id)).toEqual(['b1']);
      expect(r2.newState.players[1]!.properties.some((s) => s.color === 'kopi' && s.cards[0]?.id === 'k1')).toBe(true);
    });

    it('ambilAlih steals an entire complete set and rejects incomplete sets', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'aa1', type: 'ambilAlih', value: 5 })];
      state.players[1]!.properties = [
        { color: 'kopi', cards: [makeProp('k1', 'kopi', 1), makeProp('k2', 'kopi', 1)] }, // complete
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1)] }, // incomplete
      ];

      const badInc = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'aa1', targetPlayerId: 'p2', targetColor: 'pasar' },
      });
      expect(badInc.events[0]?.type).toBe('error');

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'aa1', targetPlayerId: 'p2', targetColor: 'kopi' },
      });
      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'jk:respondAccept' });
      expect(r2.newState.players[0]!.properties).toHaveLength(1);
      expect(r2.newState.players[0]!.properties[0]!.cards.map((c) => c.id)).toEqual(['k1', 'k2']);
      expect(r2.newState.players[1]!.properties.some((s) => s.color === 'kopi')).toBe(false);
    });
  });

  describe('7. Tolak Mentah! chain (depth 1, 2, 3)', () => {
    it('depth 1 accepted cancels effect', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'tg1', type: 'tagih', value: 3 })];
      state.players[1]!.hand = [makeCard({ id: 'tl1', type: 'tolak', value: 4 })];
      state.players[1]!.bank = [makeCard({ id: 'p2m', type: 'money', value: 5 })];

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tg1', targetPlayerId: 'p2' },
      });
      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'jk:respondTolak' });
      expect(r2.newState.pendingAction?.tolakChain).toEqual({
        initiatorTargetId: 'p2',
        responderId: 'p1',
        depth: 1,
      });
      expect(r2.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p1')).toBe(true);

      // P1 accepts -> depth 1 (odd) -> tagih cancelled, P2 keeps 5M
      const r3 = engine.handleAction(r2.newState, 'p1', { type: 'jk:respondAccept' });
      expect(r3.newState.phase).toBe('play');
      expect(r3.newState.pendingAction).toBeNull();
      expect(r3.newState.players[1]!.bank).toHaveLength(1);
      expect(r3.newState.players[0]!.bank).toHaveLength(0);
    });

    it('depth 2 accepted on payment clears tolakChain so target must still pay', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [
        makeCard({ id: 'tg1', type: 'tagih', value: 3 }),
        makeCard({ id: 'tl-p1', type: 'tolak', value: 4 }),
      ];
      state.players[1]!.hand = [makeCard({ id: 'tl-p2', type: 'tolak', value: 4 })];
      state.players[1]!.bank = [makeCard({ id: 'p2m', type: 'money', value: 5 })];

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tg1', targetPlayerId: 'p2' },
      });
      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'jk:respondTolak' }); // depth 1 -> p1
      const r3 = engine.handleAction(r2.newState, 'p1', { type: 'jk:respondTolak' }); // depth 2 -> p2
      expect(r3.newState.pendingAction?.tolakChain).toEqual({
        initiatorTargetId: 'p2',
        responderId: 'p2',
        depth: 2,
      });

      // P2 accepts depth 2 -> tolakChain cleared, still actionPending for P2 to pay!
      const r4 = engine.handleAction(r3.newState, 'p2', { type: 'jk:respondAccept' });
      expect(r4.newState.phase).toBe('actionPending');
      expect(r4.newState.pendingAction?.tolakChain).toBeNull();
      expect(getActiveResponderId(r4.newState.pendingAction)).toBe('p2');
      expect(r4.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p2')).toBe(true);

      // P2 pays 5M -> completes!
      const r5 = engine.handleAction(r4.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p2m'] },
      });
      expect(r5.newState.phase).toBe('play');
      expect(r5.newState.players[0]!.bank.map((c) => c.id)).toEqual(['p2m']);
    });

    it('depth 2 accepted on sita executes steal immediately; depth 3 accepted cancels again', () => {
      // Depth 2 on sita
      const stateA = makeControlledState(['p1', 'p2']);
      stateA.players[0]!.hand = [
        makeCard({ id: 's1', type: 'sita', value: 3 }),
        makeCard({ id: 'tl-p1', type: 'tolak', value: 4 }),
      ];
      stateA.players[1]!.hand = [makeCard({ id: 'tl-p2', type: 'tolak', value: 4 })];
      stateA.players[1]!.properties = [{ color: 'kopi', cards: [makeProp('k1', 'kopi', 1)] }];

      let s = engine.handleAction(stateA, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 's1', targetPlayerId: 'p2', targetCardId: 'k1' },
      }).newState;
      s = engine.handleAction(s, 'p2', { type: 'jk:respondTolak' }).newState; // depth 1
      s = engine.handleAction(s, 'p1', { type: 'jk:respondTolak' }).newState; // depth 2
      const finalA = engine.handleAction(s, 'p2', { type: 'jk:respondAccept' });
      expect(finalA.newState.phase).toBe('play');
      expect(finalA.newState.pendingAction).toBeNull();
      expect(finalA.newState.players[0]!.properties[0]?.cards.map((c) => c.id)).toEqual(['k1']);

      // Depth 3 on ambilAlih -> cancels again
      const stateB = makeControlledState(['p1', 'p2']);
      stateB.players[0]!.hand = [
        makeCard({ id: 'aa1', type: 'ambilAlih', value: 5 }),
        makeCard({ id: 'tl-p1', type: 'tolak', value: 4 }),
      ];
      stateB.players[1]!.hand = [
        makeCard({ id: 'tl-p2-1', type: 'tolak', value: 4 }),
        makeCard({ id: 'tl-p2-2', type: 'tolak', value: 4 }),
      ];
      stateB.players[1]!.properties = [
        { color: 'kopi', cards: [makeProp('k1', 'kopi', 1), makeProp('k2', 'kopi', 1)] },
      ];

      let sb = engine.handleAction(stateB, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'aa1', targetPlayerId: 'p2', targetColor: 'kopi' },
      }).newState;
      sb = engine.handleAction(sb, 'p2', { type: 'jk:respondTolak' }).newState; // depth 1 -> p1
      sb = engine.handleAction(sb, 'p1', { type: 'jk:respondTolak' }).newState; // depth 2 -> p2
      sb = engine.handleAction(sb, 'p2', { type: 'jk:respondTolak' }).newState; // depth 3 -> p1
      expect(sb.pendingAction?.tolakChain?.depth).toBe(3);

      const finalB = engine.handleAction(sb, 'p1', { type: 'jk:respondAccept' });
      expect(finalB.newState.phase).toBe('play');
      expect(finalB.newState.pendingAction).toBeNull();
      expect(finalB.newState.players[1]!.properties).toHaveLength(1); // P2 kept complete set!
      expect(finalB.newState.players[0]!.properties).toHaveLength(0);
    });
  });

  describe('8. Immediate win condition (3 distinct complete sets)', () => {
    function twoCompleteSets(): { color: DistrictColor; cards: JuraganCard[] }[] {
      return [
        { color: 'kopi', cards: [makeProp('k1', 'kopi', 1), makeProp('k2', 'kopi', 1)] },
        { color: 'bisnis', cards: [makeProp('b1', 'bisnis', 4), makeProp('b2', 'bisnis', 4)] },
      ];
    }

    it('wins immediately via jk:playProperty', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.properties = [
        ...twoCompleteSets(),
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1)] },
      ];
      state.players[0]!.hand = [makeProp('pa3', 'pasar', 1)];

      const res = engine.handleAction(state, 'p1', {
        type: 'jk:playProperty',
        payload: { cardId: 'pa3', color: 'pasar' },
      });
      expect(res.newState.winner).toBe('p1');
      expect(res.newState.phase).toBe('finished');
      expect(res.events.some((e) => e.type === 'gameOver' && e.data.winnerId === 'p1')).toBe(true);
    });

    it('wins immediately via free jk:moveWildcard', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.properties = [
        ...twoCompleteSets(),
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1)] },
        { color: 'hiburan', cards: [makeWild('w1', ['pasar', 'hiburan'], 2)] },
      ];

      const res = engine.handleAction(state, 'p1', {
        type: 'jk:moveWildcard',
        payload: { cardId: 'w1', toColor: 'pasar' },
      });
      expect(res.newState.winner).toBe('p1');
      expect(res.events.some((e) => e.type === 'gameOver' && e.data.winnerId === 'p1')).toBe(true);
    });

    it('wins immediately upon receiving properties in jk:respondPay', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.properties = [
        ...twoCompleteSets(),
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1)] },
      ];
      state.players[0]!.hand = [makeCard({ id: 'tr1', type: 'traktir', value: 2 })];
      state.players[1]!.properties = [{ color: 'pasar', cards: [makeProp('pa3', 'pasar', 1)] }];

      const r1 = engine.handleAction(state, 'p1', { type: 'jk:playAction', payload: { cardId: 'tr1' } });
      const r2 = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['pa3'] },
      });
      expect(r2.newState.winner).toBe('p1');
      expect(r2.newState.pendingAction).toBeNull();
      expect(r2.events.some((e) => e.type === 'gameOver' && e.data.winnerId === 'p1')).toBe(true);
    });

    it('wins immediately via sita, tukar (checking BOTH players), and ambilAlih', () => {
      // Target wins via tukar!
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [makeCard({ id: 'tk1', type: 'tukar', value: 3 })];
      state.players[0]!.properties = [{ color: 'pasar', cards: [makeProp('pa3', 'pasar', 1)] }];
      state.players[1]!.properties = [
        ...twoCompleteSets(),
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1)] },
        { color: 'wisata', cards: [makeProp('wi1', 'wisata', 3)] },
      ];

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tk1', myCardId: 'pa3', targetPlayerId: 'p2', targetCardId: 'wi1' },
      });
      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'jk:respondAccept' });
      expect(countCompleteDistinctSets(r2.newState.players[1]!)).toBe(3);
      expect(r2.newState.winner).toBe('p2');
      expect(r2.events.some((e) => e.type === 'gameOver' && e.data.winnerId === 'p2')).toBe(true);

      // Actor wins via sita
      const stateSita = makeControlledState(['p1', 'p2']);
      stateSita.players[0]!.hand = [makeCard({ id: 's1', type: 'sita', value: 3 })];
      stateSita.players[0]!.properties = [
        ...twoCompleteSets(),
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1)] },
      ];
      stateSita.players[1]!.properties = [{ color: 'pasar', cards: [makeProp('pa3', 'pasar', 1)] }];
      const st1 = engine.handleAction(stateSita, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 's1', targetPlayerId: 'p2', targetCardId: 'pa3' },
      });
      const st2 = engine.handleAction(st1.newState, 'p2', { type: 'jk:respondAccept' });
      expect(st2.newState.winner).toBe('p1');
      expect(st2.events.some((e) => e.type === 'gameOver' && e.data.winnerId === 'p1')).toBe(true);

      // Actor wins via ambilAlih
      const stateAA = makeControlledState(['p1', 'p2']);
      stateAA.players[0]!.hand = [makeCard({ id: 'aa1', type: 'ambilAlih', value: 5 })];
      stateAA.players[0]!.properties = twoCompleteSets();
      stateAA.players[1]!.properties = [
        { color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1), makeProp('pa3', 'pasar', 1)] },
      ];
      const a1 = engine.handleAction(stateAA, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'aa1', targetPlayerId: 'p2', targetColor: 'pasar' },
      });
      const a2 = engine.handleAction(a1.newState, 'p2', { type: 'jk:respondAccept' });
      expect(a2.newState.winner).toBe('p1');
      expect(a2.events.some((e) => e.type === 'gameOver' && e.data.winnerId === 'p1')).toBe(true);
    });
  });

  describe('8b. Multi-target tolak, 3rd-card pending auto-end, and wildcard transfer', () => {
    it('enforces sequential active responder order on multi-target traktir and rentDual', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.hand = [makeCard({ id: 'tr1', type: 'traktir', value: 2 })];
      state.players[1]!.bank = [makeCard({ id: 'p2m', type: 'money', value: 2 })];
      state.players[2]!.bank = [makeCard({ id: 'p3m', type: 'money', value: 2 })];
      state.players[2]!.hand = [makeCard({ id: 'tl3', type: 'tolak', value: 4 })];

      const r1 = engine.handleAction(state, 'p1', { type: 'jk:playAction', payload: { cardId: 'tr1' } });
      expect(getActiveResponderId(r1.newState.pendingAction)).toBe('p2');

      // Second target (p3) cannot pay or play tolak out of turn while p2 is active responder
      const outOfTurnPay = engine.handleAction(r1.newState, 'p3', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p3m'] },
      });
      expect(outOfTurnPay.events[0]?.type).toBe('error');

      const outOfTurnTolak = engine.handleAction(r1.newState, 'p3', { type: 'jk:respondTolak' });
      expect(outOfTurnTolak.events[0]?.type).toBe('error');
      expect(r1.newState.pendingAction?.tolakChain).toBeNull();

      // Once active target p2 pays, p3 becomes active responder and can respond cleanly
      const r2 = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p2m'] },
      });
      expect(getActiveResponderId(r2.newState.pendingAction)).toBe('p3');

      const r3 = engine.handleAction(r2.newState, 'p3', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p3m'] },
      });
      expect(r3.newState.phase).toBe('play');
      expect(r3.newState.pendingAction).toBeNull();
      expect(r3.newState.players[0]!.bank.map((c) => c.id)).toEqual(['p2m', 'p3m']);
    });

    it('cancelling one target via tolak in multi-target traktir still requires other target to pay', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.hand = [makeCard({ id: 'tr1', type: 'traktir', value: 2 })];
      state.players[1]!.hand = [makeCard({ id: 'tl1', type: 'tolak', value: 4 })];
      state.players[2]!.bank = [makeCard({ id: 'p3m', type: 'money', value: 2 })];

      let s = engine.handleAction(state, 'p1', { type: 'jk:playAction', payload: { cardId: 'tr1' } }).newState;
      s = engine.handleAction(s, 'p2', { type: 'jk:respondTolak' }).newState;

      // P3 cannot pay while tolakChain is active
      const blocked = engine.handleAction(s, 'p3', { type: 'jk:respondPay', payload: { cardIds: ['p3m'] } });
      expect(blocked.events[0]?.type).toBe('error');

      // P1 accepts P2's tolak -> P2 cancelled, now P3 must pay
      const afterTolak = engine.handleAction(s, 'p1', { type: 'jk:respondAccept' });
      expect(afterTolak.newState.phase).toBe('actionPending');
      expect(afterTolak.newState.pendingAction?.respondedPlayerIds).toEqual(['p2']);
      expect(afterTolak.events.some((e) => e.type === 'turnChange' && e.data.nextPlayerId === 'p3')).toBe(true);

      // P3 cannot use jk:respondAccept on a payment action
      const badAccept = engine.handleAction(afterTolak.newState, 'p3', { type: 'jk:respondAccept' });
      expect(badAccept.events[0]?.type).toBe('error');

      // P3 pays -> resolves back to P1
      const done = engine.handleAction(afterTolak.newState, 'p3', {
        type: 'jk:respondPay',
        payload: { cardIds: ['p3m'] },
      });
      expect(done.newState.phase).toBe('play');
      expect(done.newState.players[0]!.bank.map((c) => c.id)).toEqual(['p3m']);
    });

    it('auto-advances turn when 3rd play pendingAction finishes, and places received wildcard in best district', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.cardsPlayed = 2; // next play is the 3rd!
      state.players[0]!.properties = [{ color: 'pasar', cards: [makeProp('pa1', 'pasar', 1), makeProp('pa2', 'pasar', 1)] }];
      state.players[0]!.hand = [makeCard({ id: 'tg1', type: 'tagih', value: 3 })];
      state.players[1]!.properties = [{ color: 'kopi', cards: [makeWild('w1', ['kopi', 'pasar'], 1)] }];

      const r1 = engine.handleAction(state, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tg1', targetPlayerId: 'p2' },
      });
      expect(r1.newState.phase).toBe('actionPending');
      expect(r1.newState.cardsPlayed).toBe(3);

      // P2 pays with dual wildcard kopi/pasar -> lands in P1's pasar (completing it!), and turn auto-advances to P2!
      const r2 = engine.handleAction(r1.newState, 'p2', {
        type: 'jk:respondPay',
        payload: { cardIds: ['w1'] },
      });
      expect(r2.newState.players[0]!.properties.find((s) => s.color === 'pasar')?.cards).toHaveLength(3);
      expect(r2.newState.currentTurn).toBe(1);
      expect(r2.newState.cardsPlayed).toBe(0);
      expect(r2.newState.phase).toBe('play');
    });
  });

  describe('9. Server-synthetic pass timeout in actionPending, play, and discard', () => {
    it('auto-pays in actionPending payment and auto-accepts in actionPending steal/tolak', () => {
      // Payment timeout
      const statePay = makeControlledState(['p1', 'p2']);
      statePay.players[0]!.hand = [makeCard({ id: 'tg1', type: 'tagih', value: 3 })];
      statePay.players[1]!.bank = [
        makeCard({ id: 'b1', type: 'money', value: 2 }),
        makeCard({ id: 'b2', type: 'money', value: 3 }),
      ];

      const r1 = engine.handleAction(statePay, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tg1', targetPlayerId: 'p2' },
      });
      const r2 = engine.handleAction(r1.newState, 'p2', { type: 'pass' });
      expect(r2.newState.phase).toBe('play');
      expect(r2.newState.players[0]!.bank.map((c) => c.id)).toEqual(['b1', 'b2']);

      // Steal timeout -> auto-accepts
      const stateSita = makeControlledState(['p1', 'p2']);
      stateSita.players[0]!.hand = [makeCard({ id: 's1', type: 'sita', value: 3 })];
      stateSita.players[1]!.properties = [{ color: 'kopi', cards: [makeProp('k1', 'kopi', 1)] }];
      const s1 = engine.handleAction(stateSita, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 's1', targetPlayerId: 'p2', targetCardId: 'k1' },
      });
      const s2 = engine.handleAction(s1.newState, 'p2', { type: 'pass' });
      expect(s2.newState.phase).toBe('play');
      expect(s2.newState.players[0]!.properties[0]?.cards.map((c) => c.id)).toEqual(['k1']);
    });

    it('auto-discards lowest-value excess cards while preserving 0M rainbow wildcards on pass in play/discard', () => {
      const state = makeControlledState(['p1', 'p2']);
      state.players[0]!.hand = [
        makeWild('rainbow', [...ALL_DISTRICTS], 0),
        makeCard({ id: 'hi', type: 'money', value: 10 }),
        makeCard({ id: 'lo1', type: 'money', value: 1 }),
        makeCard({ id: 'lo2', type: 'money', value: 1 }),
        makeCard({ id: 'm3', type: 'money', value: 3 }),
        makeCard({ id: 'm4', type: 'money', value: 4 }),
        makeCard({ id: 'm5', type: 'money', value: 5 }),
        makeCard({ id: 'm6', type: 'money', value: 2 }),
        makeCard({ id: 'm7', type: 'money', value: 2 }),
      ]; // 9 cards -> must drop 2 lowest non-wildcards (lo1, lo2), keeping rainbow wildcard
      state.phase = 'discard';

      const res = engine.handleAction(state, 'p1', { type: 'pass' });
      expect(res.newState.phase).toBe('play');
      expect(res.newState.currentTurn).toBe(1);
      expect(res.newState.players[0]!.hand).toHaveLength(7);
      expect(res.newState.players[0]!.hand.some((c) => c.id === 'lo1' || c.id === 'lo2')).toBe(false);
      expect(res.newState.players[0]!.hand.some((c) => c.id === 'rainbow')).toBe(true);
      expect(res.newState.players[0]!.hand.some((c) => c.id === 'hi')).toBe(true);
    });
  });

  describe('10. removePlayer handling', () => {
    it('declares survivor winner when <= 1 player remains', () => {
      const state = engine.createInitialState(['p1', 'p2']);
      const outcome = engine.removePlayer(state, 'p1');
      expect(outcome).toEqual({ playerOrder: ['p2'], gameOver: true });
      expect(state.winner).toBe('p2');
      expect(state.phase).toBe('finished');
    });

    it('clears pendingAction and starts next player turn cleanly when source leaves in 3p game', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.hand = [makeCard({ id: 'tr1', type: 'traktir', value: 2 })];
      state.players[1]!.hand = [makeCard({ id: 'x1', type: 'money', value: 1 })];
      const r1 = engine.handleAction(state, 'p1', { type: 'jk:playAction', payload: { cardId: 'tr1' } });
      expect(r1.newState.phase).toBe('actionPending');

      const outcome = engine.removePlayer(r1.newState, 'p1');
      expect(outcome).toEqual({ playerOrder: ['p2', 'p3'] });
      expect(r1.newState.pendingAction).toBeNull();
      expect(r1.newState.phase).toBe('play');
      expect(r1.newState.players[r1.newState.currentTurn]!.id).toBe('p2');
      expect(r1.newState.cardsPlayed).toBe(0);
      expect(r1.newState.players[0]!.hand).toHaveLength(3); // 1 + 2 drawn for new turn
    });

    it('prunes leaving target from pendingAction (and clears tolakChain if initiator left)', () => {
      const state = makeControlledState(['p1', 'p2', 'p3']);
      state.players[0]!.hand = [makeCard({ id: 'tr1', type: 'traktir', value: 2 })];
      state.players[1]!.hand = [makeCard({ id: 'tl1', type: 'tolak', value: 4 })];
      let s = engine.handleAction(state, 'p1', { type: 'jk:playAction', payload: { cardId: 'tr1' } }).newState;
      s = engine.handleAction(s, 'p2', { type: 'jk:respondTolak' }).newState;

      // P2 leaves while tolakChain is active -> p3 still needs to respond
      const out1 = engine.removePlayer(s, 'p2');
      expect(out1).toEqual({ playerOrder: ['p1', 'p3'] });
      expect(s.phase).toBe('actionPending');
      expect(s.pendingAction?.tolakChain).toBeNull();
      expect(s.pendingAction?.targetPlayerIds).toEqual(['p3']);
      expect(getActiveResponderId(s.pendingAction)).toBe('p3');

      // Now test removing the sole target of tagih -> pendingAction resolves cleanly back to p1
      const state2 = makeControlledState(['p1', 'p2', 'p3']);
      state2.players[0]!.hand = [makeCard({ id: 'tg1', type: 'tagih', value: 3 })];
      const s2 = engine.handleAction(state2, 'p1', {
        type: 'jk:playAction',
        payload: { cardId: 'tg1', targetPlayerId: 'p2' },
      }).newState;
      const out2 = engine.removePlayer(s2, 'p2');
      expect(out2).toEqual({ playerOrder: ['p1', 'p3'] });
      expect(s2.pendingAction).toBeNull();
      expect(s2.phase).toBe('play');
      expect(s2.players[s2.currentTurn]!.id).toBe('p1');
    });
  });
});
