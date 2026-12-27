import type {
  DistrictColor,
  GameAction,
  JuraganCard,
  JuraganKotaView,
  JuraganPendingAction,
  JuraganPlayerView,
} from '../../types';
import type { BotStrategy } from '../types';
import { DISTRICT_SET_SIZE } from '../../games/juragan-kota/deck';
import {
  findBestWildcardColor,
  getActiveResponderId,
  getSetRent,
  isSetComplete,
  selectAutoPaymentCardIds,
} from '../../games/juragan-kota/rules';

const MAX_PLAYS_PER_TURN = 3;
const MAX_HAND_SIZE = 7;

function playerAssetValue(player: JuraganPlayerView): number {
  let total = 0;
  for (const c of player.bank) total += c.value;
  for (const set of player.properties) {
    for (const c of set.cards) total += c.value;
  }
  return total;
}

function countCompleteSets(player: JuraganPlayerView): number {
  const colors = new Set<DistrictColor>();
  for (const set of player.properties) {
    if (isSetComplete(set)) colors.add(set.color);
  }
  return colors.size;
}

function missingForIncompleteColor(player: JuraganPlayerView, color: DistrictColor): number | null {
  const inc = player.properties.find((s) => s.color === color && !isSetComplete(s));
  if (!inc) return null;
  return DISTRICT_SET_SIZE[color] - inc.cards.length;
}

function findBestRentPlay(
  me: JuraganPlayerView,
  opponents: readonly JuraganPlayerView[],
  hand: readonly JuraganCard[],
): { card: JuraganCard; color: DistrictColor; targetPlayerId?: string; rent: number } | null {
  if (opponents.length === 0) return null;

  const richestOpponent = [...opponents].sort(
    (a, b) => playerAssetValue(b) - playerAssetValue(a),
  )[0]!;

  let best: { card: JuraganCard; color: DistrictColor; targetPlayerId?: string; rent: number; score: number } | null = null;

  for (const card of hand) {
    if (card.type !== 'rentDual' && card.type !== 'rentWild') continue;
    const allowed = card.colors ?? [];
    for (const color of allowed) {
      const sets = me.properties.filter((s) => s.color === color && s.cards.length > 0);
      if (sets.length === 0) continue;
      const rent = Math.max(...sets.map((s) => getSetRent(s)));
      if (rent <= 0) continue;

      // rentDual hits all opponents; rentWild hits one chosen opponent.
      const score = card.type === 'rentDual' ? rent * opponents.length : rent;
      if (!best || score > best.score) {
        best = {
          card,
          color,
          ...(card.type === 'rentWild' ? { targetPlayerId: richestOpponent.id } : {}),
          rent,
          score,
        };
      }
    }
  }

  return best
    ? {
        card: best.card,
        color: best.color,
        ...(best.targetPlayerId ? { targetPlayerId: best.targetPlayerId } : {}),
        rent: best.rent,
      }
    : null;
}

function discardWeight(me: JuraganPlayerView, card: JuraganCard): number {
  switch (card.type) {
    case 'wildcard':
      return 100;
    case 'ambilAlih':
      return 95;
    case 'tolak':
      return 90;
    case 'property': {
      const color = card.colors?.[0];
      const missing = color ? missingForIncompleteColor(me, color) : null;
      const progressBonus = missing === 1 ? 30 : missing !== null ? 15 : 0;
      return 40 + card.value * 5 + progressBonus;
    }
    case 'doubleRent':
      return 35;
    case 'rentWild':
      return 32;
    case 'sita':
    case 'tukar':
      return 30;
    case 'draw2':
      return 28;
    case 'tagih':
      return 25;
    case 'traktir':
      return 22;
    case 'rentDual':
      return 18;
    case 'money':
      return card.value * 3;
  }
}

function decidePendingAction(
  me: JuraganPlayerView,
  hand: readonly JuraganCard[],
  pending: JuraganPendingAction,
): GameAction {
  const hasTolak = hand.some((c) => c.type === 'tolak');

  if (pending.tolakChain) {
    if (!hasTolak) return { type: 'jk:respondAccept' };
    if (pending.kind === 'ambilAlih') {
      return { type: 'jk:respondTolak' };
    }
    if (pending.kind === 'sita' || pending.kind === 'tukar') {
      return Math.random() < 0.65 ? { type: 'jk:respondTolak' } : { type: 'jk:respondAccept' };
    }
    if (pending.kind === 'pay' && (pending.amount ?? 0) >= 5) {
      return Math.random() < 0.6 ? { type: 'jk:respondTolak' } : { type: 'jk:respondAccept' };
    }
    return { type: 'jk:respondAccept' };
  }

  if (pending.kind === 'pay') {
    const amount = pending.amount ?? 0;
    const myAssets = playerAssetValue(me);
    if (hasTolak && amount >= 5 && myAssets > 0 && Math.random() < 0.6) {
      return { type: 'jk:respondTolak' };
    }
    const cardIds = selectAutoPaymentCardIds(me, amount);
    return { type: 'jk:respondPay', payload: { cardIds } };
  }

  if (pending.kind === 'ambilAlih') {
    return hasTolak ? { type: 'jk:respondTolak' } : { type: 'jk:respondAccept' };
  }

  // sita or tukar
  if (hasTolak && Math.random() < 0.75) {
    return { type: 'jk:respondTolak' };
  }
  return { type: 'jk:respondAccept' };
}

function decidePlayAction(
  view: JuraganKotaView,
  me: JuraganPlayerView,
  hand: readonly JuraganCard[],
  opponents: readonly JuraganPlayerView[],
): GameAction {
  if (view.cardsPlayed >= MAX_PLAYS_PER_TURN) {
    return { type: 'jk:endTurn' };
  }

  // 1. Play single-color property card (prefer completing or advancing a set).
  const propertyCards = hand.filter(
    (c): c is JuraganCard & { colors: DistrictColor[] } =>
      c.type === 'property' && Array.isArray(c.colors) && c.colors.length > 0,
  );
  if (propertyCards.length > 0) {
    const bestProp = [...propertyCards].sort((a, b) => {
      const aColor = a.colors[0]!;
      const bColor = b.colors[0]!;
      const aMissing = missingForIncompleteColor(me, aColor) ?? 99;
      const bMissing = missingForIncompleteColor(me, bColor) ?? 99;
      if (aMissing !== bMissing) return aMissing - bMissing;
      return b.value - a.value;
    })[0]!;
    return {
      type: 'jk:playProperty',
      payload: { cardId: bestProp.id, color: bestProp.colors[0]! },
    };
  }

  // 2. Play wildcard property card onto its optimal district.
  const wildcards = hand.filter(
    (c) => c.type === 'wildcard' && Array.isArray(c.colors) && c.colors.length > 0,
  );
  if (wildcards.length > 0) {
    const bestWild = [...wildcards].sort((a, b) => {
      const aColor = findBestWildcardColor(me, a);
      const bColor = findBestWildcardColor(me, b);
      const aMissing = missingForIncompleteColor(me, aColor) ?? 99;
      const bMissing = missingForIncompleteColor(me, bColor) ?? 99;
      if (aMissing !== bMissing) return aMissing - bMissing;
      return b.value - a.value;
    })[0]!;
    return {
      type: 'jk:playProperty',
      payload: { cardId: bestWild.id, color: findBestWildcardColor(me, bestWild) },
    };
  }

  // 3. Play draw2 to expand options.
  const draw2 = hand.find((c) => c.type === 'draw2');
  if (draw2) {
    return { type: 'jk:playAction', payload: { cardId: draw2.id } };
  }

  // 4. Combo doubleRent before a valid rent card when enough plays remain (cardsPlayed <= 1).
  const bestRent = findBestRentPlay(me, opponents, hand);
  const doubleRent = hand.find((c) => c.type === 'doubleRent');
  if (doubleRent && bestRent && view.cardsPlayed <= 1) {
    return { type: 'jk:playAction', payload: { cardId: doubleRent.id } };
  }

  // 5. Play rentDual / rentWild if we have a valid district with rent > 0.
  if (bestRent) {
    return {
      type: 'jk:playAction',
      payload: {
        cardId: bestRent.card.id,
        color: bestRent.color,
        ...(bestRent.targetPlayerId ? { targetPlayerId: bestRent.targetPlayerId } : {}),
      },
    };
  }

  // 6. Play ambilAlih on an opponent's complete set (prioritize biggest threat).
  const ambilAlih = hand.find((c) => c.type === 'ambilAlih');
  if (ambilAlih) {
    const myCompleteColors = new Set<DistrictColor>(
      me.properties.filter(isSetComplete).map((s) => s.color),
    );
    let bestTarget: { targetPlayerId: string; targetColor: DistrictColor; score: number } | null = null;
    for (const opp of opponents) {
      const oppCompleteCount = countCompleteSets(opp);
      for (const set of opp.properties) {
        if (!isSetComplete(set)) continue;
        const distinctBonus = myCompleteColors.has(set.color) ? 0 : 20;
        const score = oppCompleteCount * 30 + distinctBonus + getSetRent(set);
        if (!bestTarget || score > bestTarget.score) {
          bestTarget = { targetPlayerId: opp.id, targetColor: set.color, score };
        }
      }
    }
    if (bestTarget) {
      return {
        type: 'jk:playAction',
        payload: {
          cardId: ambilAlih.id,
          targetPlayerId: bestTarget.targetPlayerId,
          targetColor: bestTarget.targetColor,
        },
      };
    }
  }

  // 7. Play sita on an opponent's incomplete property card.
  const sita = hand.find((c) => c.type === 'sita');
  if (sita) {
    let bestSita: { targetPlayerId: string; targetCardId: string; score: number } | null = null;
    for (const opp of opponents) {
      for (const set of opp.properties) {
        if (isSetComplete(set)) continue;
        for (const card of set.cards) {
          const missing = missingForIncompleteColor(me, set.color);
          const synergy = missing === 1 ? 40 : missing !== null ? 20 : 0;
          const score = synergy + (card.type === 'wildcard' ? 15 : 0) + card.value * 3;
          if (!bestSita || score > bestSita.score) {
            bestSita = { targetPlayerId: opp.id, targetCardId: card.id, score };
          }
        }
      }
    }
    if (bestSita) {
      return {
        type: 'jk:playAction',
        payload: {
          cardId: sita.id,
          targetPlayerId: bestSita.targetPlayerId,
          targetCardId: bestSita.targetCardId,
        },
      };
    }
  }

  // 8. Play tukar to swap our weakest incomplete property for a better opponent incomplete property.
  const tukar = hand.find((c) => c.type === 'tukar');
  if (tukar) {
    const myIncomplete: { card: JuraganCard; color: DistrictColor; score: number }[] = [];
    for (const set of me.properties) {
      if (isSetComplete(set)) continue;
      for (const card of set.cards) {
        const progressWeight = (set.cards.length - 1) * 15;
        const score = progressWeight + (card.type === 'wildcard' ? 20 : 0) + card.value * 3;
        myIncomplete.push({ card, color: set.color, score });
      }
    }
    if (myIncomplete.length > 0) {
      myIncomplete.sort((a, b) => a.score - b.score);
      const give = myIncomplete[0]!;

      let bestTake: { targetPlayerId: string; targetCardId: string; gain: number } | null = null;
      for (const opp of opponents) {
        for (const set of opp.properties) {
          if (isSetComplete(set)) continue;
          for (const card of set.cards) {
            const missing = missingForIncompleteColor(me, set.color);
            const synergy = set.color !== give.color && missing === 1 ? 40 : set.color !== give.color && missing !== null ? 20 : 0;
            const takeScore = synergy + (card.type === 'wildcard' ? 20 : 0) + card.value * 3;
            const gain = takeScore - give.score;
            if (gain > 0 && (!bestTake || gain > bestTake.gain)) {
              bestTake = { targetPlayerId: opp.id, targetCardId: card.id, gain };
            }
          }
        }
      }
      if (bestTake) {
        return {
          type: 'jk:playAction',
          payload: {
            cardId: tukar.id,
            targetPlayerId: bestTake.targetPlayerId,
            myCardId: give.card.id,
            targetCardId: bestTake.targetCardId,
          },
        };
      }
    }
  }

  // 9. Play tagih on richest opponent with assets.
  const tagih = hand.find((c) => c.type === 'tagih');
  if (tagih) {
    const richest = [...opponents]
      .filter((o) => playerAssetValue(o) > 0)
      .sort((a, b) => playerAssetValue(b) - playerAssetValue(a))[0];
    if (richest) {
      return {
        type: 'jk:playAction',
        payload: { cardId: tagih.id, targetPlayerId: richest.id },
      };
    }
  }

  // 10. Play traktir if at least one opponent has assets.
  const traktir = hand.find((c) => c.type === 'traktir');
  if (traktir && opponents.some((o) => playerAssetValue(o) > 0)) {
    return { type: 'jk:playAction', payload: { cardId: traktir.id } };
  }

  // 11. Bank money (highest value first), or bank excess unplayable action/rent cards.
  const moneyCards = hand.filter((c) => c.type === 'money' && c.value > 0);
  if (moneyCards.length > 0) {
    const highest = [...moneyCards].sort((a, b) => b.value - a.value)[0]!;
    return { type: 'jk:playBank', payload: { cardId: highest.id } };
  }

  const tolakCount = hand.filter((c) => c.type === 'tolak').length;
  const hasRentInHand = hand.some((c) => c.type === 'rentDual' || c.type === 'rentWild');
  const bankableActions = hand.filter((c) => {
    if (c.type === 'property' || c.type === 'wildcard' || c.value <= 0) return false;
    // Keep at least 1 Tolak Mentah! for defense unless hand is overflowing.
    if (c.type === 'tolak' && tolakCount <= 1 && hand.length <= MAX_HAND_SIZE) return false;
    // Hold Ambil Alih unless hand is overflowing.
    if (c.type === 'ambilAlih' && hand.length <= MAX_HAND_SIZE) return false;
    // Hold Double Rent if paired with a rent card and hand is not overflowing.
    if (c.type === 'doubleRent' && hasRentInHand && hand.length <= MAX_HAND_SIZE) return false;
    return true;
  });
  if (bankableActions.length > 0) {
    const pick = [...bankableActions].sort((a, b) => a.value - b.value)[0]!;
    return { type: 'jk:playBank', payload: { cardId: pick.id } };
  }

  // 12. End turn.
  return { type: 'jk:endTurn' };
}

export const juraganKotaBot: BotStrategy<JuraganKotaView> = {
  gameType: 'juragan-kota',
  decideAction(view, botId) {
    if (!view || view.winner !== null || view.phase === 'finished') return null;

    const me = view.players.find((p) => p.id === botId);
    if (!me || !me.hand) return null;

    if (view.phase === 'actionPending') {
      if (!view.pendingAction) return null;
      if (getActiveResponderId(view.pendingAction) !== botId) return null;
      return decidePendingAction(me, me.hand, view.pendingAction);
    }

    const currentActor = view.players[view.currentTurn];
    if (!currentActor || currentActor.id !== botId) return null;

    if (view.phase === 'discard') {
      const excess = me.hand.length - MAX_HAND_SIZE;
      if (excess <= 0) return null;
      const cardIds = [...me.hand]
        .sort((a, b) => {
          const diff = discardWeight(me, a) - discardWeight(me, b);
          return diff !== 0 ? diff : a.value - b.value;
        })
        .slice(0, excess)
        .map((c) => c.id);
      return { type: 'jk:discard', payload: { cardIds } };
    }

    if (view.phase === 'play') {
      const opponents = view.players.filter((p) => p.id !== botId);
      return decidePlayAction(view, me, me.hand, opponents);
    }

    return null;
  },
};
