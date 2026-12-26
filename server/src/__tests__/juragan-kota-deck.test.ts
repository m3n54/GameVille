import { describe, it, expect } from 'vitest';
import {
  createJuraganDeck,
  DISTRICT_SET_SIZE,
  DISTRICT_RENTS,
  ALL_DISTRICTS,
  shuffleCards,
  drawCards,
} from '../games/juragan-kota/deck';
import {
  isSetComplete,
  getSetRent,
  countCompleteDistinctSets,
  addPropertyCard,
  removeAssetCard,
  totalAssetValue,
  getActiveResponderId,
  selectAutoPaymentCardIds,
  findBestWildcardColor,
  type JuraganKotaState,
  type JuraganPlayerState,
} from '../games/juragan-kota/rules';
import { juraganKotaPlayerView, juraganKotaSpectatorView } from '../games/juragan-kota/view';
import type { JuraganCard, JuraganPendingAction } from '../types';

describe('Juragan Kota deck & rules', () => {
  it('builds an exact 80-card original deck with exact category counts and unique ids', () => {
    const deck = createJuraganDeck();
    expect(deck).toHaveLength(80);
    expect(new Set(deck.map((c) => c.id)).size).toBe(80);

    const byType = (t: string) => deck.filter((c) => c.type === t).length;
    expect(byType('money')).toBe(18);
    expect(byType('property')).toBe(22);
    expect(byType('wildcard')).toBe(8);
    expect(byType('rentDual')).toBe(8);
    expect(byType('rentWild')).toBe(2);
    expect(byType('draw2')).toBe(5);
    expect(byType('doubleRent')).toBe(2);
    expect(byType('traktir')).toBe(3);
    expect(byType('tagih')).toBe(3);
    expect(byType('sita')).toBe(3);
    expect(byType('tukar')).toBe(2);
    expect(byType('ambilAlih')).toBe(1);
    expect(byType('tolak')).toBe(3);
    expect(ALL_DISTRICTS).toHaveLength(8);

    // Money denominations: 1M x6, 2M x5, 3M x3, 4M x2, 5M x1, 10M x1
    const moneyValues = deck.filter((c) => c.type === 'money').map((c) => c.value).sort((a, b) => a - b);
    expect(moneyValues).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5, 10]);

    // Wildcards: 6 dual (2 colors, value > 0) + 2 rainbow (8 colors, value 0)
    const wildcards = deck.filter((c) => c.type === 'wildcard');
    expect(wildcards.filter((c) => c.colors?.length === 2 && c.value > 0)).toHaveLength(6);
    expect(wildcards.filter((c) => c.colors?.length === 8 && c.value === 0)).toHaveLength(2);

    // Properties: every district has exact DISTRICT_SET_SIZE count of single-color property cards
    for (const district of ALL_DISTRICTS) {
      const props = deck.filter((c) => c.type === 'property' && c.colors?.[0] === district);
      expect(props).toHaveLength(DISTRICT_SET_SIZE[district]);
    }
  });

  it('shuffleCards returns a new array without mutating input', () => {
    const original = [1, 2, 3, 4, 5, 6];
    const snapshot = [...original];
    const shuffled = shuffleCards(original, () => 0.25);
    expect(original).toEqual(snapshot);
    expect(shuffled).not.toBe(original);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(snapshot);
  });

  it('auto-reshuffles discard pile when drawing past empty deck and handles exhausted piles', () => {
    const deck = createJuraganDeck();
    const state = { deck: deck.slice(0, 1), discardPile: deck.slice(1, 5) };
    const drawn = drawCards(state, 3);
    expect(drawn).toHaveLength(3);
    expect(state.deck.length + state.discardPile.length).toBe(2);

    // Drawing more than remaining total cards stops cleanly without looping
    const rest = drawCards(state, 10);
    expect(rest).toHaveLength(2);
    expect(state.deck).toHaveLength(0);
    expect(state.discardPile).toHaveLength(0);
  });

  it('computes complete sets, rent values, and requires 3 distinct complete district colors to win', () => {
    expect(DISTRICT_SET_SIZE.kopi).toBe(2);
    expect(DISTRICT_RENTS.bisnis).toEqual([3, 8]);

    const player: JuraganPlayerState = { id: 'p1', hand: [], bank: [], properties: [] };
    const makeProp = (id: string, color: 'kopi' | 'bisnis' | 'pasar'): JuraganCard => ({
      id,
      type: 'property',
      name: id,
      value: 1,
      colors: [color],
    });

    // Two complete 'kopi' sets still count as only 1 distinct complete color!
    addPropertyCard(player, makeProp('k1', 'kopi'), 'kopi');
    addPropertyCard(player, makeProp('k2', 'kopi'), 'kopi');
    addPropertyCard(player, makeProp('k3', 'kopi'), 'kopi');
    addPropertyCard(player, makeProp('k4', 'kopi'), 'kopi');
    expect(player.properties).toHaveLength(2);
    expect(isSetComplete(player.properties[0]!)).toBe(true);
    expect(getSetRent(player.properties[0]!)).toBe(2);
    expect(countCompleteDistinctSets(player)).toBe(1);

    addPropertyCard(player, makeProp('b1', 'bisnis'), 'bisnis');
    addPropertyCard(player, makeProp('b2', 'bisnis'), 'bisnis');
    addPropertyCard(player, makeProp('pa1', 'pasar'), 'pasar');
    addPropertyCard(player, makeProp('pa2', 'pasar'), 'pasar');
    addPropertyCard(player, makeProp('pa3', 'pasar'), 'pasar');
    expect(countCompleteDistinctSets(player)).toBe(3);
  });

  it('removeAssetCard cleans up empty sets and totalAssetValue sums bank + properties', () => {
    const player: JuraganPlayerState = {
      id: 'p1',
      hand: [],
      bank: [{ id: 'm1', type: 'money', name: '2M', value: 2 }],
      properties: [
        { color: 'kopi', cards: [{ id: 'k1', type: 'property', name: 'Kedai Kopi', value: 1, colors: ['kopi'] }] },
      ],
    };
    expect(totalAssetValue(player)).toBe(3);

    const removedProp = removeAssetCard(player, 'k1');
    expect(removedProp).toEqual({
      card: { id: 'k1', type: 'property', name: 'Kedai Kopi', value: 1, colors: ['kopi'] },
      source: 'property',
      color: 'kopi',
    });
    expect(player.properties).toHaveLength(0);
    expect(totalAssetValue(player)).toBe(2);

    const removedBank = removeAssetCard(player, 'm1');
    expect(removedBank?.source).toBe('bank');
    expect(player.bank).toHaveLength(0);
    expect(removeAssetCard(player, 'nonexistent')).toBeNull();
  });

  it('getActiveResponderId prioritizes tolakChain responder before first unresponded target', () => {
    expect(getActiveResponderId(null)).toBeNull();

    const pending: JuraganPendingAction = {
      kind: 'pay',
      sourcePlayerId: 'p1',
      targetPlayerIds: ['p2', 'p3'],
      respondedPlayerIds: ['p2'],
      cardName: 'Traktir Semua',
      amount: 2,
    };
    expect(getActiveResponderId(pending)).toBe('p3');

    pending.tolakChain = { initiatorTargetId: 'p3', responderId: 'p1', depth: 1 };
    expect(getActiveResponderId(pending)).toBe('p1');
  });

  it('findBestWildcardColor prefers an incomplete set closest to completion', () => {
    const player: JuraganPlayerState = {
      id: 'p1',
      hand: [],
      bank: [],
      properties: [
        {
          color: 'pasar',
          cards: [
            { id: 'pa1', type: 'property', name: 'Pasar Pagi', value: 1, colors: ['pasar'] },
            { id: 'pa2', type: 'property', name: 'Sentra Jajanan', value: 1, colors: ['pasar'] },
          ],
        },
      ],
    };
    const dualWild: JuraganCard = {
      id: 'w1',
      type: 'wildcard',
      name: 'Distrik Ganda: Kopi/Pasar',
      value: 1,
      colors: ['kopi', 'pasar'],
    };
    expect(findBestWildcardColor(player, dualWild)).toBe('pasar');

    // When pasar is complete, prefer kopi instead of starting a duplicate pasar set
    addPropertyCard(player, { id: 'pa3', type: 'property', name: 'Kantin Kota', value: 1, colors: ['pasar'] }, 'pasar');
    expect(findBestWildcardColor(player, dualWild)).toBe('kopi');
  });

  it('selects bank cards before incomplete properties before complete sets for auto payment', () => {
    const player: JuraganPlayerState = {
      id: 'p1',
      hand: [],
      bank: [{ id: 'm1', type: 'money', name: '1M', value: 1 }],
      properties: [
        {
          color: 'bisnis',
          cards: [
            { id: 'b1', type: 'property', name: 'B1', value: 4, colors: ['bisnis'] },
            { id: 'b2', type: 'property', name: 'B2', value: 4, colors: ['bisnis'] },
          ],
        },
        { color: 'kopi', cards: [{ id: 'k1', type: 'property', name: 'K1', value: 1, colors: ['kopi'] }] },
      ],
    };
    expect(selectAutoPaymentCardIds(player, 2)).toEqual(['m1', 'k1']);

    // When player cannot cover debt, all assets (including 0M rainbow wildcard) are selected
    const poorPlayer: JuraganPlayerState = {
      id: 'p2',
      hand: [],
      bank: [{ id: 'm1', type: 'money', name: '1M', value: 1 }],
      properties: [
        { color: 'kopi', cards: [{ id: 'rw1', type: 'wildcard', name: 'Distrik Pelangi', value: 0, colors: [...ALL_DISTRICTS] }] },
      ],
    };
    expect(selectAutoPaymentCardIds(poorPlayer, 5)).toEqual(['m1', 'rw1']);
    expect(selectAutoPaymentCardIds(poorPlayer, 1)).toEqual(['m1']);
  });

  it('strictly hides deck and opponent hands in playerView, throws on unauthorized viewer, and hides ALL hands in spectatorView', () => {
    const deck = createJuraganDeck();
    const state: JuraganKotaState = {
      players: [
        { id: 'p1', hand: [deck[0]!, deck[1]!], bank: [deck[2]!], properties: [] },
        { id: 'p2', hand: [deck[3]!, deck[4]!], bank: [], properties: [] },
      ],
      deck: deck.slice(5),
      discardPile: [deck[5]!],
      currentTurn: 0,
      cardsPlayed: 0,
      phase: 'play',
      rentMultiplier: 1,
      pendingAction: null,
      winner: null,
      lastLog: 'Permainan dimulai',
    };

    const p1View = juraganKotaPlayerView(state, 'p1');
    expect((p1View as unknown as { deck?: unknown }).deck).toBeUndefined();
    expect(p1View.deckCount).toBe(75);
    expect(p1View.discardCount).toBe(1);
    expect(p1View.discardTop?.id).toBe(deck[5]!.id);
    expect(p1View.players[0]!.hand).toHaveLength(2);
    expect(p1View.players[1]!.hand).toBeUndefined();
    expect(p1View.players[1]!.handCount).toBe(2);

    // Deep-clone check: mutating projected arrays must not mutate internal state
    p1View.players[0]!.hand!.pop();
    p1View.players[0]!.bank.pop();
    expect(state.players[0]!.hand).toHaveLength(2);
    expect(state.players[0]!.bank).toHaveLength(1);

    // Unauthorized viewer throws while game is active (matching seaBattleView)
    expect(() => juraganKotaPlayerView(state, undefined)).toThrow();
    expect(() => juraganKotaPlayerView(state, 'intruder')).toThrow();

    const specView = juraganKotaSpectatorView(state);
    expect((specView as unknown as { deck?: unknown }).deck).toBeUndefined();
    expect(specView.players[0]!.hand).toBeUndefined();
    expect(specView.players[1]!.hand).toBeUndefined();
    expect(specView.players[0]!.handCount).toBe(2);
    expect(specView.players[1]!.handCount).toBe(2);
  });
});
