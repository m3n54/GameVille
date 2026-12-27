import type {
  DistrictColor,
  DistrictSet,
  JuraganCard,
  JuraganPendingAction,
  JuraganPhase,
} from '../../types';
import { ALL_DISTRICTS, DISTRICT_RENTS, DISTRICT_SET_SIZE } from './deck';

export interface JuraganPlayerState {
  id: string;
  hand: JuraganCard[];
  bank: JuraganCard[];
  properties: DistrictSet[];
}

export interface JuraganKotaState {
  players: JuraganPlayerState[];
  deck: JuraganCard[];
  discardPile: JuraganCard[];
  currentTurn: number;
  cardsPlayed: number;
  phase: JuraganPhase;
  rentMultiplier: number;
  pendingAction: JuraganPendingAction | null;
  winner: string | null;
  lastLog: string;
}

export function isSetComplete(set: DistrictSet): boolean {
  return set.cards.length >= DISTRICT_SET_SIZE[set.color];
}

export function getSetRent(set: DistrictSet): number {
  if (set.cards.length === 0) return 0;
  const table = DISTRICT_RENTS[set.color];
  const idx = Math.min(set.cards.length, table.length) - 1;
  return table[idx] ?? 0;
}

export function countCompleteDistinctSets(player: { properties: DistrictSet[] }): number {
  const completeColors = new Set<DistrictColor>();
  for (const set of player.properties) {
    if (isSetComplete(set)) {
      completeColors.add(set.color);
    }
  }
  return completeColors.size;
}

export function addPropertyCard(
  player: { properties: DistrictSet[] },
  card: JuraganCard,
  color: DistrictColor,
): void {
  const existing = player.properties.find((s) => s.color === color && !isSetComplete(s));
  if (existing) {
    existing.cards.push(card);
  } else {
    player.properties.push({ color, cards: [card] });
  }
}

export function consolidateIncompleteSets(
  player: { properties: DistrictSet[] },
  color: DistrictColor,
): void {
  const targetSize = DISTRICT_SET_SIZE[color];
  const incomplete = player.properties.filter(
    (s) => s.color === color && s.cards.length < targetSize,
  );
  if (incomplete.length < 2) return;

  let dstIdx = 0;
  let srcIdx = incomplete.length - 1;
  while (dstIdx < srcIdx) {
    const dst = incomplete[dstIdx]!;
    const src = incomplete[srcIdx]!;
    const space = targetSize - dst.cards.length;
    if (space <= 0) {
      dstIdx++;
      continue;
    }
    if (src.cards.length === 0) {
      srcIdx--;
      continue;
    }
    const takeCount = Math.min(space, src.cards.length);
    dst.cards.push(...src.cards.splice(0, takeCount));
    if (dst.cards.length >= targetSize) dstIdx++;
    if (src.cards.length === 0) srcIdx--;
  }

  player.properties = player.properties.filter((s) => s.cards.length > 0);
}

export function removeAssetCard(
  player: { bank: JuraganCard[]; properties: DistrictSet[] },
  cardId: string,
): { card: JuraganCard; source: 'bank' | 'property'; color?: DistrictColor } | null {
  const bankIdx = player.bank.findIndex((c) => c.id === cardId);
  if (bankIdx !== -1) {
    const [card] = player.bank.splice(bankIdx, 1);
    return card ? { card, source: 'bank' } : null;
  }

  for (let i = 0; i < player.properties.length; i++) {
    const set = player.properties[i]!;
    const cardIdx = set.cards.findIndex((c) => c.id === cardId);
    if (cardIdx !== -1) {
      const [card] = set.cards.splice(cardIdx, 1);
      const color = set.color;
      if (set.cards.length === 0) {
        player.properties.splice(i, 1);
      }
      consolidateIncompleteSets(player, color);
      return card ? { card, source: 'property', color } : null;
    }
  }

  return null;
}

export function totalAssetValue(player: { bank: JuraganCard[]; properties: DistrictSet[] }): number {
  let sum = 0;
  for (const card of player.bank) {
    sum += card.value;
  }
  for (const set of player.properties) {
    for (const card of set.cards) {
      sum += card.value;
    }
  }
  return sum;
}

export function getActiveResponderId(pendingAction: JuraganPendingAction | null): string | null {
  if (!pendingAction) return null;
  if (pendingAction.tolakChain) {
    return pendingAction.tolakChain.responderId;
  }
  const responded = new Set(pendingAction.respondedPlayerIds);
  return pendingAction.targetPlayerIds.find((id) => !responded.has(id)) ?? null;
}

export function selectAutoPaymentCardIds(
  player: { bank: JuraganCard[]; properties: DistrictSet[] },
  amount: number,
): string[] {
  if (amount <= 0) return [];

  const bankCards = [...player.bank].filter((c) => c.value > 0).sort((a, b) => a.value - b.value);
  const incompletePropCards: JuraganCard[] = [];
  const completePropCards: JuraganCard[] = [];
  const zeroValueCards: JuraganCard[] = [];

  for (const card of player.bank) {
    if (card.value <= 0) zeroValueCards.push(card);
  }
  for (const set of player.properties) {
    const bucket = isSetComplete(set) ? completePropCards : incompletePropCards;
    for (const card of set.cards) {
      if (card.value > 0) {
        bucket.push(card);
      } else {
        zeroValueCards.push(card);
      }
    }
  }

  incompletePropCards.sort((a, b) => a.value - b.value);
  completePropCards.sort((a, b) => a.value - b.value);

  const ordered = [...bankCards, ...incompletePropCards, ...completePropCards, ...zeroValueCards];
  const selected: string[] = [];
  let paid = 0;
  for (const card of ordered) {
    if (paid >= amount) break;
    selected.push(card.id);
    paid += card.value;
  }
  return selected;
}

export function findBestWildcardColor(
  player: { properties: DistrictSet[] },
  card: JuraganCard,
): DistrictColor {
  const validColors: readonly DistrictColor[] =
    card.colors && card.colors.length > 0 ? card.colors : ALL_DISTRICTS;

  // 1. Prefer an incomplete set of one of the card's valid colors, closest to completion.
  let bestIncomplete: { color: DistrictColor; missing: number; maxRent: number } | null = null;
  for (const color of validColors) {
    const incomplete = player.properties.find((s) => s.color === color && !isSetComplete(s));
    if (!incomplete) continue;
    const missing = DISTRICT_SET_SIZE[color] - incomplete.cards.length;
    const rentTable = DISTRICT_RENTS[color];
    const maxRent = rentTable[rentTable.length - 1] ?? 0;
    if (
      !bestIncomplete ||
      missing < bestIncomplete.missing ||
      (missing === bestIncomplete.missing && maxRent > bestIncomplete.maxRent)
    ) {
      bestIncomplete = { color, missing, maxRent };
    }
  }
  if (bestIncomplete) return bestIncomplete.color;

  // 2. Otherwise prefer a valid color not yet completed (to progress toward 3 distinct sets).
  const completedColors = new Set<DistrictColor>(
    player.properties.filter(isSetComplete).map((s) => s.color),
  );
  const uncompletedColor = validColors.find((c) => !completedColors.has(c));
  if (uncompletedColor) return uncompletedColor;

  return validColors[0]!;
}
