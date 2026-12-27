import { BaseGame, type GameEvent } from '../base';
import type {
  DistrictColor,
  GameType,
  JuraganCard,
  JuraganPendingAction,
} from '../../types';
import { ALL_DISTRICTS, createJuraganDeck, drawCards, shuffleCards } from './deck';
import {
  addPropertyCard,
  consolidateIncompleteSets,
  countCompleteDistinctSets,
  findBestWildcardColor,
  getActiveResponderId,
  getSetRent,
  isSetComplete,
  removeAssetCard,
  selectAutoPaymentCardIds,
  type JuraganKotaState,
  type JuraganPlayerState,
} from './rules';

export { juraganKotaPlayerView, juraganKotaSpectatorView } from './view';
export { getActiveResponderId, type JuraganKotaState, type JuraganPlayerState } from './rules';

const MAX_PLAYS_PER_TURN = 3;
const MAX_HAND_SIZE = 7;
const WIN_SET_COUNT = 3;

function isValidDistrictColor(value: unknown): value is DistrictColor {
  return typeof value === 'string' && ALL_DISTRICTS.includes(value as DistrictColor);
}

function errorResult(
  state: JuraganKotaState,
  message: string,
): { newState: JuraganKotaState; events: GameEvent[] } {
  return { newState: state, events: [{ type: 'error', data: { message } }] };
}

function findPlayer(state: JuraganKotaState, playerId: string): JuraganPlayerState | undefined {
  return state.players.find((p) => p.id === playerId);
}

function removeHandCard(player: JuraganPlayerState, cardId: string): JuraganCard | null {
  const idx = player.hand.findIndex((c) => c.id === cardId);
  if (idx === -1) return null;
  const [card] = player.hand.splice(idx, 1);
  return card ?? null;
}

function findPropertyCardInfo(
  player: JuraganPlayerState,
  cardId: string,
): { card: JuraganCard; color: DistrictColor; setIndex: number; cardIndex: number; complete: boolean } | null {
  for (let setIndex = 0; setIndex < player.properties.length; setIndex++) {
    const set = player.properties[setIndex]!;
    const cardIndex = set.cards.findIndex((c) => c.id === cardId);
    if (cardIndex !== -1) {
      const card = set.cards[cardIndex]!;
      return {
        card,
        color: set.color,
        setIndex,
        cardIndex,
        complete: isSetComplete(set),
      };
    }
  }
  return null;
}

function resolveIncomingPropertyColor(
  recipient: JuraganPlayerState,
  card: JuraganCard,
  fallbackColor?: DistrictColor,
): DistrictColor {
  if (card.type === 'wildcard') {
    return findBestWildcardColor(recipient, card);
  }
  return card.colors?.[0] ?? fallbackColor ?? 'kopi';
}

function drawOpeningCards(state: JuraganKotaState, player: JuraganPlayerState): void {
  const count = player.hand.length === 0 ? 5 : 2;
  player.hand.push(...drawCards(state, count));
}

function checkWin(
  state: JuraganKotaState,
  candidateIds: readonly string[],
  events: GameEvent[],
): boolean {
  for (const id of candidateIds) {
    const player = findPlayer(state, id);
    if (player && countCompleteDistinctSets(player) >= WIN_SET_COUNT) {
      state.winner = player.id;
      state.phase = 'finished';
      state.pendingAction = null;
      events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
      events.push({ type: 'gameOver', data: { winnerId: player.id } });
      return true;
    }
  }
  return false;
}

function advanceTurn(state: JuraganKotaState, events: GameEvent[]): void {
  state.currentTurn = (state.currentTurn + 1) % state.players.length;
  state.cardsPlayed = 0;
  state.rentMultiplier = 1;
  state.phase = 'play';
  state.pendingAction = null;

  const nextPlayer = state.players[state.currentTurn]!;
  drawOpeningCards(state, nextPlayer);

  events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
  events.push({ type: 'turnChange', data: { nextPlayerId: nextPlayer.id } });
}

function finishCurrentTurnOrDiscard(state: JuraganKotaState, events: GameEvent[]): void {
  const actor = state.players[state.currentTurn]!;
  state.pendingAction = null;
  state.rentMultiplier = 1;

  if (actor.hand.length > MAX_HAND_SIZE) {
    state.phase = 'discard';
    events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
    events.push({ type: 'turnChange', data: { nextPlayerId: actor.id } });
    return;
  }

  advanceTurn(state, events);
}

function afterPlayOrPendingResolved(
  state: JuraganKotaState,
  events: GameEvent[],
  returningFromPending: boolean,
): void {
  state.pendingAction = null;
  if (state.cardsPlayed >= MAX_PLAYS_PER_TURN) {
    finishCurrentTurnOrDiscard(state, events);
    return;
  }

  state.phase = 'play';
  events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
  if (returningFromPending) {
    const current = state.players[state.currentTurn]!;
    events.push({ type: 'turnChange', data: { nextPlayerId: current.id } });
  }
}

function executeAssetTransfer(
  state: JuraganKotaState,
  pending: JuraganPendingAction,
  targetId: string,
): string[] {
  const source = findPlayer(state, pending.sourcePlayerId);
  const target = findPlayer(state, targetId);
  if (!source || !target) return [];

  if (pending.kind === 'sita') {
    if (!pending.targetCardId) return [];
    const removed = removeAssetCard(target, pending.targetCardId);
    if (removed) {
      const destColor = resolveIncomingPropertyColor(source, removed.card, removed.color);
      addPropertyCard(source, removed.card, destColor);
      state.lastLog = `${pending.cardName}: menyita ${removed.card.name}`;
    }
    return [source.id];
  }

  if (pending.kind === 'tukar') {
    if (!pending.myCardId || !pending.targetCardId) return [];
    const myInfo = findPropertyCardInfo(source, pending.myCardId);
    const targetInfo = findPropertyCardInfo(target, pending.targetCardId);
    if (myInfo && targetInfo) {
      const removedMine = removeAssetCard(source, pending.myCardId);
      const removedTarget = removeAssetCard(target, pending.targetCardId);
      if (removedMine && removedTarget) {
        const sourceDest = resolveIncomingPropertyColor(source, removedTarget.card, removedTarget.color);
        const targetDest = resolveIncomingPropertyColor(target, removedMine.card, removedMine.color);
        addPropertyCard(source, removedTarget.card, sourceDest);
        addPropertyCard(target, removedMine.card, targetDest);
        state.lastLog = `${pending.cardName}: menukar ${removedMine.card.name} dengan ${removedTarget.card.name}`;
      }
    }
    return [source.id, target.id];
  }

  if (pending.kind === 'ambilAlih') {
    if (!pending.targetColor) return [];
    const setIdx = target.properties.findIndex(
      (s) => s.color === pending.targetColor && isSetComplete(s),
    );
    if (setIdx !== -1) {
      const [stolenSet] = target.properties.splice(setIdx, 1);
      if (stolenSet) {
        source.properties.push({ color: stolenSet.color, cards: [...stolenSet.cards] });
        state.lastLog = `${pending.cardName}: mengambil alih set lengkap ${stolenSet.color}`;
      }
    }
    return [source.id];
  }

  return [];
}

function finalizeTargetResponse(
  state: JuraganKotaState,
  pending: JuraganPendingAction,
  events: GameEvent[],
): void {
  const allResponded = pending.targetPlayerIds.every((id) =>
    pending.respondedPlayerIds.includes(id),
  );
  if (allResponded) {
    afterPlayOrPendingResolved(state, events, true);
    return;
  }

  const nextResponder = getActiveResponderId(pending);
  events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
  if (nextResponder) {
    events.push({ type: 'turnChange', data: { nextPlayerId: nextResponder } });
  }
}

export class JuraganKotaEngine extends BaseGame {
  gameType: GameType = 'juragan-kota';

  createInitialState(
    playerOrder: string[],
    rng: () => number = Math.random,
  ): JuraganKotaState {
    const pile = {
      deck: shuffleCards(createJuraganDeck(), rng),
      discardPile: [] as JuraganCard[],
    };

    const players: JuraganPlayerState[] = playerOrder.map((id) => ({
      id,
      hand: drawCards(pile, 5, rng),
      bank: [],
      properties: [],
    }));

    // Opening player immediately draws 2 cards so turn 1 starts ready to play.
    if (players[0]) {
      players[0].hand.push(...drawCards(pile, 2, rng));
    }

    return {
      players,
      deck: pile.deck,
      discardPile: pile.discardPile,
      currentTurn: 0,
      cardsPlayed: 0,
      phase: 'play',
      rentMultiplier: 1,
      pendingAction: null,
      winner: null,
      lastLog: 'Permainan Juragan Kota dimulai!',
    };
  }

  handleAction(
    state: JuraganKotaState,
    playerId: string,
    action: { type: string; payload?: unknown },
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    if (state.winner || state.phase === 'finished') {
      return { newState: state, events: [] };
    }

    switch (action.type) {
      case 'jk:playBank':
        return this.handlePlayBank(state, playerId, action.payload);
      case 'jk:playProperty':
        return this.handlePlayProperty(state, playerId, action.payload);
      case 'jk:moveWildcard':
        return this.handleMoveWildcard(state, playerId, action.payload);
      case 'jk:playAction':
        return this.handlePlayAction(state, playerId, action.payload);
      case 'jk:respondPay':
        return this.handleRespondPay(state, playerId, action.payload);
      case 'jk:respondTolak':
        return this.handleRespondTolak(state, playerId);
      case 'jk:respondAccept':
        return this.handleRespondAccept(state, playerId);
      case 'jk:discard':
        return this.handleDiscard(state, playerId, action.payload);
      case 'jk:endTurn':
        return this.handleEndTurn(state, playerId);
      case 'pass':
        return this.handlePass(state, playerId);
      default:
        return errorResult(state, 'Aksi tidak dikenal');
    }
  }

  override removePlayer(
    state: JuraganKotaState,
    playerId: string,
  ): { playerOrder: string[]; gameOver?: boolean } {
    if (state.winner) {
      return { playerOrder: state.players.map((p) => p.id) };
    }

    const idx = state.players.findIndex((p) => p.id === playerId);
    if (idx === -1) {
      return { playerOrder: state.players.map((p) => p.id) };
    }

    const wasCurrentTurn = idx === state.currentTurn;
    const [removed] = state.players.splice(idx, 1);

    if (state.players.length <= 1) {
      const survivor = state.players[0];
      state.winner = survivor ? survivor.id : 'none';
      state.phase = 'finished';
      state.pendingAction = null;
      state.currentTurn = 0;
      state.lastLog = survivor ? 'Lawan keluar — menang otomatis!' : 'Semua pemain keluar';
      return { playerOrder: survivor ? [survivor.id] : [], gameOver: true };
    }

    // Return leaving player's cards to discardPile so deck stays well-stocked.
    if (removed) {
      state.discardPile.push(...removed.hand, ...removed.bank);
      for (const set of removed.properties) {
        state.discardPile.push(...set.cards);
      }
    }

    if (state.currentTurn > idx) {
      state.currentTurn -= 1;
    } else if (state.currentTurn >= state.players.length) {
      state.currentTurn = 0;
    }

    if (state.pendingAction) {
      const pending = state.pendingAction;
      if (pending.sourcePlayerId === playerId) {
        state.pendingAction = null;
        state.cardsPlayed = 0;
        state.rentMultiplier = 1;
        state.phase = 'play';
        const nextCurrent = state.players[state.currentTurn]!;
        drawOpeningCards(state, nextCurrent);
      } else {
        pending.targetPlayerIds = pending.targetPlayerIds.filter((id) => id !== playerId);
        pending.respondedPlayerIds = pending.respondedPlayerIds.filter((id) => id !== playerId);
        if (pending.tolakChain && pending.tolakChain.initiatorTargetId === playerId) {
          pending.tolakChain = null;
        }

        const allDone = pending.targetPlayerIds.every((id) =>
          pending.respondedPlayerIds.includes(id),
        );
        if (allDone) {
          state.pendingAction = null;
          if (state.cardsPlayed >= MAX_PLAYS_PER_TURN) {
            const cur = state.players[state.currentTurn]!;
            state.rentMultiplier = 1;
            if (cur.hand.length > MAX_HAND_SIZE) {
              state.phase = 'discard';
            } else {
              state.currentTurn = (state.currentTurn + 1) % state.players.length;
              state.cardsPlayed = 0;
              state.phase = 'play';
              drawOpeningCards(state, state.players[state.currentTurn]!);
            }
          } else {
            state.phase = 'play';
          }
        }
      }
    } else if (wasCurrentTurn) {
      state.cardsPlayed = 0;
      state.rentMultiplier = 1;
      state.phase = 'play';
      drawOpeningCards(state, state.players[state.currentTurn]!);
    }

    return { playerOrder: state.players.map((p) => p.id) };
  }

  private assertPlayTurn(
    state: JuraganKotaState,
    playerId: string,
    requirePlayBudget = true,
  ): { player: JuraganPlayerState } | { error: string } {
    if (state.phase !== 'play') {
      return { error: 'Tidak bisa memainkan kartu pada fase ini' };
    }
    const current = state.players[state.currentTurn];
    if (!current || current.id !== playerId) {
      return { error: 'Bukan giliranmu!' };
    }
    if (requirePlayBudget && state.cardsPlayed >= MAX_PLAYS_PER_TURN) {
      return { error: 'Batas 3 kartu per giliran sudah tercapai' };
    }
    return { player: current };
  }

  private handlePlayBank(
    state: JuraganKotaState,
    playerId: string,
    payload: unknown,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    const check = this.assertPlayTurn(state, playerId, true);
    if ('error' in check) return errorResult(state, check.error);

    const cardId = (payload as { cardId?: unknown } | undefined)?.cardId;
    if (typeof cardId !== 'string') return errorResult(state, 'Kartu tidak valid');

    const card = check.player.hand.find((c) => c.id === cardId);
    if (!card) return errorResult(state, 'Kartu tidak ada di tanganmu');

    if (card.type === 'property' || card.type === 'wildcard' || card.value <= 0) {
      return errorResult(state, 'Kartu properti atau bernilai 0M tidak bisa disimpan ke Bank');
    }

    removeHandCard(check.player, cardId);
    check.player.bank.push(card);
    state.cardsPlayed += 1;
    state.lastLog = `Menyimpan ${card.name} (${card.value}M) ke Bank`;

    const events: GameEvent[] = [];
    afterPlayOrPendingResolved(state, events, false);
    return { newState: { ...state }, events };
  }

  private handlePlayProperty(
    state: JuraganKotaState,
    playerId: string,
    payload: unknown,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    const check = this.assertPlayTurn(state, playerId, true);
    if ('error' in check) return errorResult(state, check.error);

    const { cardId, color } = (payload as { cardId?: unknown; color?: unknown } | undefined) ?? {};
    if (typeof cardId !== 'string' || !isValidDistrictColor(color)) {
      return errorResult(state, 'Kartu atau distrik tidak valid');
    }

    const card = check.player.hand.find((c) => c.id === cardId);
    if (!card) return errorResult(state, 'Kartu tidak ada di tanganmu');

    if (card.type !== 'property' && card.type !== 'wildcard') {
      return errorResult(state, 'Kartu ini bukan properti');
    }
    if (!card.colors?.includes(color)) {
      return errorResult(state, 'Warna distrik tidak sesuai dengan kartu');
    }

    removeHandCard(check.player, cardId);
    addPropertyCard(check.player, card, color);
    state.cardsPlayed += 1;
    state.lastLog = `Memasang ${card.name} ke distrik ${color}`;

    const events: GameEvent[] = [];
    if (checkWin(state, [check.player.id], events)) {
      return { newState: { ...state }, events };
    }
    afterPlayOrPendingResolved(state, events, false);
    return { newState: { ...state }, events };
  }

  private handleMoveWildcard(
    state: JuraganKotaState,
    playerId: string,
    payload: unknown,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    const check = this.assertPlayTurn(state, playerId, false);
    if ('error' in check) return errorResult(state, check.error);

    const { cardId, toColor } = (payload as { cardId?: unknown; toColor?: unknown } | undefined) ?? {};
    if (typeof cardId !== 'string' || !isValidDistrictColor(toColor)) {
      return errorResult(state, 'Kartu atau warna tujuan tidak valid');
    }

    const info = findPropertyCardInfo(check.player, cardId);
    if (!info) return errorResult(state, 'Kartu tidak ditemukan di mejamu');
    if (info.card.type !== 'wildcard') return errorResult(state, 'Hanya kartu wildcard yang bisa dipindah warna');
    if (!info.card.colors?.includes(toColor)) return errorResult(state, 'Warna tujuan tidak diizinkan untuk wildcard ini');
    if (info.color === toColor) return errorResult(state, 'Wildcard sudah berada di distrik tersebut');

    const oldSet = check.player.properties[info.setIndex]!;
    oldSet.cards.splice(info.cardIndex, 1);
    if (oldSet.cards.length === 0) {
      check.player.properties.splice(info.setIndex, 1);
    }
    consolidateIncompleteSets(check.player, info.color);
    addPropertyCard(check.player, info.card, toColor);
    state.lastLog = `Memindahkan ${info.card.name} ke distrik ${toColor}`;

    const events: GameEvent[] = [];
    if (checkWin(state, [check.player.id], events)) {
      return { newState: { ...state }, events };
    }
    events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
    return { newState: { ...state }, events };
  }

  private handlePlayAction(
    state: JuraganKotaState,
    playerId: string,
    payload: unknown,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    const check = this.assertPlayTurn(state, playerId, true);
    if ('error' in check) return errorResult(state, check.error);

    const p = (payload as {
      cardId?: unknown;
      color?: unknown;
      targetPlayerId?: unknown;
      targetCardId?: unknown;
      myCardId?: unknown;
      targetColor?: unknown;
    } | undefined) ?? {};

    if (typeof p.cardId !== 'string') return errorResult(state, 'Kartu tidak valid');
    const card = check.player.hand.find((c) => c.id === p.cardId);
    if (!card) return errorResult(state, 'Kartu tidak ada di tanganmu');

    const events: GameEvent[] = [];

    switch (card.type) {
      case 'money':
      case 'property':
      case 'wildcard':
        return errorResult(state, 'Kartu ini bukan kartu aksi');

      case 'tolak':
        return errorResult(state, 'Tolak Mentah! hanya bisa dipakai saat membalas aksi atau disimpan ke Bank');

      case 'draw2': {
        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        check.player.hand.push(...drawCards(state, 2));
        state.cardsPlayed += 1;
        state.lastLog = `Memainkan ${card.name} (+2 kartu)`;
        afterPlayOrPendingResolved(state, events, false);
        return { newState: { ...state }, events };
      }

      case 'doubleRent': {
        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.rentMultiplier = Math.min(4, state.rentMultiplier * 2);
        state.cardsPlayed += 1;
        state.lastLog = `Memainkan ${card.name} (sewa berikutnya ×${state.rentMultiplier})`;
        afterPlayOrPendingResolved(state, events, false);
        return { newState: { ...state }, events };
      }

      case 'rentDual':
      case 'rentWild': {
        if (!isValidDistrictColor(p.color) || !card.colors?.includes(p.color)) {
          return errorResult(state, 'Distrik sewa tidak valid');
        }
        const matchingSets = check.player.properties.filter(
          (s) => s.color === p.color && s.cards.length > 0,
        );
        if (matchingSets.length === 0) {
          return errorResult(state, 'Kamu tidak memiliki properti di distrik tersebut');
        }
        const baseRent = Math.max(...matchingSets.map((s) => getSetRent(s)));
        if (baseRent <= 0) {
          return errorResult(state, 'Nilai sewa distrik adalah 0M');
        }

        let targets: string[];
        if (card.type === 'rentDual') {
          targets = state.players.filter((pl) => pl.id !== check.player.id).map((pl) => pl.id);
        } else {
          if (typeof p.targetPlayerId !== 'string' || p.targetPlayerId === check.player.id || !findPlayer(state, p.targetPlayerId)) {
            return errorResult(state, 'Pilih 1 lawan untuk ditagih sewa');
          }
          targets = [p.targetPlayerId];
        }
        if (targets.length === 0) return errorResult(state, 'Tidak ada lawan untuk ditagih');

        const amount = baseRent * state.rentMultiplier;
        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.rentMultiplier = 1;
        state.cardsPlayed += 1;
        state.phase = 'actionPending';
        state.pendingAction = {
          kind: 'pay',
          sourcePlayerId: check.player.id,
          targetPlayerIds: targets,
          respondedPlayerIds: [],
          cardName: card.name,
          amount,
          tolakChain: null,
        };
        state.lastLog = `Menagih ${card.name} (${p.color}) sebesar ${amount}M`;

        const responder = getActiveResponderId(state.pendingAction);
        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        if (responder) events.push({ type: 'turnChange', data: { nextPlayerId: responder } });
        return { newState: { ...state }, events };
      }

      case 'traktir': {
        const targets = state.players.filter((pl) => pl.id !== check.player.id).map((pl) => pl.id);
        if (targets.length === 0) return errorResult(state, 'Tidak ada lawan');

        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.cardsPlayed += 1;
        state.phase = 'actionPending';
        state.pendingAction = {
          kind: 'pay',
          sourcePlayerId: check.player.id,
          targetPlayerIds: targets,
          respondedPlayerIds: [],
          cardName: card.name,
          amount: 2,
          tolakChain: null,
        };
        state.lastLog = `Memainkan ${card.name} (semua lawan bayar 2M)`;

        const responder = getActiveResponderId(state.pendingAction);
        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        if (responder) events.push({ type: 'turnChange', data: { nextPlayerId: responder } });
        return { newState: { ...state }, events };
      }

      case 'tagih': {
        if (typeof p.targetPlayerId !== 'string' || p.targetPlayerId === check.player.id || !findPlayer(state, p.targetPlayerId)) {
          return errorResult(state, 'Pilih 1 lawan untuk ditagih utang');
        }

        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.cardsPlayed += 1;
        state.phase = 'actionPending';
        state.pendingAction = {
          kind: 'pay',
          sourcePlayerId: check.player.id,
          targetPlayerIds: [p.targetPlayerId],
          respondedPlayerIds: [],
          cardName: card.name,
          amount: 5,
          tolakChain: null,
        };
        state.lastLog = `Memainkan ${card.name} (5M)`;

        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        events.push({ type: 'turnChange', data: { nextPlayerId: p.targetPlayerId } });
        return { newState: { ...state }, events };
      }

      case 'sita': {
        if (typeof p.targetPlayerId !== 'string' || p.targetPlayerId === check.player.id) {
          return errorResult(state, 'Target tidak valid');
        }
        const target = findPlayer(state, p.targetPlayerId);
        if (!target || typeof p.targetCardId !== 'string') {
          return errorResult(state, 'Properti target tidak valid');
        }
        const targetInfo = findPropertyCardInfo(target, p.targetCardId);
        if (!targetInfo) return errorResult(state, 'Properti target tidak ditemukan');
        if (targetInfo.complete) {
          return errorResult(state, 'Tidak bisa menyita properti dari set yang sudah lengkap');
        }

        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.cardsPlayed += 1;
        state.phase = 'actionPending';
        state.pendingAction = {
          kind: 'sita',
          sourcePlayerId: check.player.id,
          targetPlayerIds: [target.id],
          respondedPlayerIds: [],
          cardName: card.name,
          targetCardId: p.targetCardId,
          tolakChain: null,
        };
        state.lastLog = `Memainkan ${card.name} terhadap ${targetInfo.card.name}`;

        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        events.push({ type: 'turnChange', data: { nextPlayerId: target.id } });
        return { newState: { ...state }, events };
      }

      case 'tukar': {
        if (typeof p.targetPlayerId !== 'string' || p.targetPlayerId === check.player.id) {
          return errorResult(state, 'Target tidak valid');
        }
        const target = findPlayer(state, p.targetPlayerId);
        if (!target || typeof p.myCardId !== 'string' || typeof p.targetCardId !== 'string') {
          return errorResult(state, 'Pilih properti milikmu dan properti target');
        }
        const myInfo = findPropertyCardInfo(check.player, p.myCardId);
        if (!myInfo) return errorResult(state, 'Properti milikmu tidak ditemukan');
        if (myInfo.complete) {
          return errorResult(state, 'Tidak bisa menukar properti dari set lengkap milikmu');
        }
        const targetInfo = findPropertyCardInfo(target, p.targetCardId);
        if (!targetInfo) return errorResult(state, 'Properti target tidak ditemukan');
        if (targetInfo.complete) {
          return errorResult(state, 'Tidak bisa menukar properti dari set lengkap lawan');
        }

        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.cardsPlayed += 1;
        state.phase = 'actionPending';
        state.pendingAction = {
          kind: 'tukar',
          sourcePlayerId: check.player.id,
          targetPlayerIds: [target.id],
          respondedPlayerIds: [],
          cardName: card.name,
          myCardId: p.myCardId,
          targetCardId: p.targetCardId,
          tolakChain: null,
        };
        state.lastLog = `Memainkan ${card.name} (${myInfo.card.name} ↔ ${targetInfo.card.name})`;

        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        events.push({ type: 'turnChange', data: { nextPlayerId: target.id } });
        return { newState: { ...state }, events };
      }

      case 'ambilAlih': {
        if (typeof p.targetPlayerId !== 'string' || p.targetPlayerId === check.player.id) {
          return errorResult(state, 'Target tidak valid');
        }
        const target = findPlayer(state, p.targetPlayerId);
        if (!target || !isValidDistrictColor(p.targetColor)) {
          return errorResult(state, 'Distrik target tidak valid');
        }
        const hasComplete = target.properties.some(
          (s) => s.color === p.targetColor && isSetComplete(s),
        );
        if (!hasComplete) {
          return errorResult(state, 'Target tidak memiliki set lengkap pada distrik tersebut');
        }

        removeHandCard(check.player, card.id);
        state.discardPile.push(card);
        state.cardsPlayed += 1;
        state.phase = 'actionPending';
        state.pendingAction = {
          kind: 'ambilAlih',
          sourcePlayerId: check.player.id,
          targetPlayerIds: [target.id],
          respondedPlayerIds: [],
          cardName: card.name,
          targetColor: p.targetColor,
          tolakChain: null,
        };
        state.lastLog = `Memainkan ${card.name} untuk set lengkap ${p.targetColor}`;

        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        events.push({ type: 'turnChange', data: { nextPlayerId: target.id } });
        return { newState: { ...state }, events };
      }
    }
  }

  private handleRespondPay(
    state: JuraganKotaState,
    playerId: string,
    payload: unknown,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    if (state.phase !== 'actionPending' || !state.pendingAction) {
      return errorResult(state, 'Tidak ada tagihan yang menunggu');
    }
    const pending = state.pendingAction;
    if (pending.tolakChain) {
      return errorResult(state, 'Selesaikan rantai Tolak Mentah! terlebih dahulu');
    }
    if (pending.kind !== 'pay') {
      return errorResult(state, 'Aksi ini bukan tagihan pembayaran');
    }
    if (getActiveResponderId(pending) !== playerId) {
      return errorResult(state, 'Bukan giliranmu membayar');
    }

    const rawCardIds = (payload as { cardIds?: unknown } | undefined)?.cardIds;
    if (!Array.isArray(rawCardIds) || !rawCardIds.every((id) => typeof id === 'string')) {
      return errorResult(state, 'Daftar kartu pembayaran tidak valid');
    }
    const cardIds = rawCardIds as string[];
    if (new Set(cardIds).size !== cardIds.length) {
      return errorResult(state, 'Kartu pembayaran tidak boleh duplikat');
    }

    const payer = findPlayer(state, playerId);
    const source = findPlayer(state, pending.sourcePlayerId);
    if (!payer || !source) return errorResult(state, 'Pemain tidak ditemukan');

    const ownedAssets = new Map<string, JuraganCard>();
    for (const c of payer.bank) ownedAssets.set(c.id, c);
    for (const set of payer.properties) {
      for (const c of set.cards) ownedAssets.set(c.id, c);
    }

    let selectedTotal = 0;
    for (const id of cardIds) {
      const card = ownedAssets.get(id);
      if (!card) return errorResult(state, 'Kartu pembayaran bukan milikmu');
      selectedTotal += card.value;
    }

    const amount = pending.amount ?? 0;
    const allAssetsSelected = cardIds.length === ownedAssets.size;
    if (selectedTotal < amount && !allAssetsSelected) {
      return errorResult(state, `Pembayaran kurang (pilih minimal ${amount}M atau seluruh asetmu)`);
    }

    for (const id of cardIds) {
      const removed = removeAssetCard(payer, id);
      if (!removed) continue;
      if (removed.card.type === 'property' || removed.card.type === 'wildcard') {
        const destColor = resolveIncomingPropertyColor(source, removed.card, removed.color);
        addPropertyCard(source, removed.card, destColor);
      } else {
        source.bank.push(removed.card);
      }
    }

    pending.respondedPlayerIds.push(playerId);
    state.lastLog =
      cardIds.length === 0
        ? `Tidak punya aset untuk membayar ${pending.cardName}`
        : `Membayar ${selectedTotal}M untuk ${pending.cardName}`;

    const events: GameEvent[] = [];
    if (checkWin(state, [source.id], events)) {
      return { newState: { ...state }, events };
    }

    finalizeTargetResponse(state, pending, events);
    return { newState: { ...state }, events };
  }

  private handleRespondTolak(
    state: JuraganKotaState,
    playerId: string,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    if (state.phase !== 'actionPending' || !state.pendingAction) {
      return errorResult(state, 'Tidak ada aksi yang bisa ditolak');
    }
    const pending = state.pendingAction;
    const responder = findPlayer(state, playerId);
    if (!responder) return errorResult(state, 'Pemain tidak ditemukan');

    if (!pending.tolakChain) {
      if (getActiveResponderId(pending) !== playerId) {
        return errorResult(state, 'Bukan giliranmu menolak aksi ini');
      }
    } else if (pending.tolakChain.responderId !== playerId) {
      return errorResult(state, 'Bukan giliranmu merespons Tolak Mentah!');
    }

    const tolakIdx = responder.hand.findIndex((c) => c.type === 'tolak');
    if (tolakIdx === -1) {
      return errorResult(state, 'Kamu tidak punya kartu Tolak Mentah!');
    }
    const [tolakCard] = responder.hand.splice(tolakIdx, 1);
    if (tolakCard) {
      state.discardPile.push(tolakCard);
    }

    if (!pending.tolakChain) {
      pending.tolakChain = {
        initiatorTargetId: playerId,
        responderId: pending.sourcePlayerId,
        depth: 1,
      };
      state.lastLog = `Memainkan Tolak Mentah! melawan ${pending.cardName}`;
    } else {
      const nextResponder =
        playerId === pending.sourcePlayerId
          ? pending.tolakChain.initiatorTargetId
          : pending.sourcePlayerId;
      pending.tolakChain = {
        initiatorTargetId: pending.tolakChain.initiatorTargetId,
        responderId: nextResponder,
        depth: pending.tolakChain.depth + 1,
      };
      state.lastLog = `Membalas dengan Tolak Mentah! (rantai ×${pending.tolakChain.depth})`;
    }

    const events: GameEvent[] = [
      { type: 'jkUpdate', data: { log: state.lastLog } },
      { type: 'turnChange', data: { nextPlayerId: pending.tolakChain.responderId } },
    ];
    return { newState: { ...state }, events };
  }

  private handleRespondAccept(
    state: JuraganKotaState,
    playerId: string,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    if (state.phase !== 'actionPending' || !state.pendingAction) {
      return errorResult(state, 'Tidak ada aksi yang menunggu');
    }
    const pending = state.pendingAction;
    const events: GameEvent[] = [];

    if (pending.tolakChain) {
      if (pending.tolakChain.responderId !== playerId) {
        return errorResult(state, 'Bukan giliranmu merespons');
      }
      const { initiatorTargetId, depth } = pending.tolakChain;
      pending.tolakChain = null;

      if (depth % 2 === 1) {
        // Odd depth: original action against initiatorTargetId is CANCELLED.
        if (!pending.respondedPlayerIds.includes(initiatorTargetId)) {
          pending.respondedPlayerIds.push(initiatorTargetId);
        }
        state.lastLog = `${pending.cardName} berhasil ditolak!`;
        finalizeTargetResponse(state, pending, events);
        return { newState: { ...state }, events };
      }

      // Even depth: counter-tolak succeeded -> original action proceeds!
      if (pending.kind === 'pay') {
        state.lastLog = `Tolak Mentah! dibalas — target wajib membayar ${pending.amount ?? 0}M`;
        const nextResponder = getActiveResponderId(pending) ?? initiatorTargetId;
        events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
        events.push({ type: 'turnChange', data: { nextPlayerId: nextResponder } });
        return { newState: { ...state }, events };
      }

      const candidates = executeAssetTransfer(state, pending, initiatorTargetId);
      if (!pending.respondedPlayerIds.includes(initiatorTargetId)) {
        pending.respondedPlayerIds.push(initiatorTargetId);
      }
      if (checkWin(state, candidates, events)) {
        return { newState: { ...state }, events };
      }
      finalizeTargetResponse(state, pending, events);
      return { newState: { ...state }, events };
    }

    // No tolakChain: only valid for non-payment asset actions.
    if (pending.kind === 'pay') {
      return errorResult(state, 'Gunakan bayar untuk menyelesaikan tagihan');
    }
    if (getActiveResponderId(pending) !== playerId) {
      return errorResult(state, 'Bukan giliranmu merespons');
    }

    const candidates = executeAssetTransfer(state, pending, playerId);
    pending.respondedPlayerIds.push(playerId);
    if (checkWin(state, candidates, events)) {
      return { newState: { ...state }, events };
    }
    finalizeTargetResponse(state, pending, events);
    return { newState: { ...state }, events };
  }

  private handleDiscard(
    state: JuraganKotaState,
    playerId: string,
    payload: unknown,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    if (state.phase !== 'discard') {
      return errorResult(state, 'Tidak sedang dalam fase buang kartu');
    }
    const actor = state.players[state.currentTurn];
    if (!actor || actor.id !== playerId) {
      return errorResult(state, 'Bukan giliranmu!');
    }

    const rawCardIds = (payload as { cardIds?: unknown } | undefined)?.cardIds;
    if (!Array.isArray(rawCardIds) || rawCardIds.length === 0 || !rawCardIds.every((id) => typeof id === 'string')) {
      return errorResult(state, 'Pilih kartu yang ingin dibuang');
    }
    const cardIds = rawCardIds as string[];
    if (new Set(cardIds).size !== cardIds.length) {
      return errorResult(state, 'Kartu buangan tidak boleh duplikat');
    }
    if (actor.hand.length - cardIds.length < MAX_HAND_SIZE) {
      return errorResult(state, `Buang maksimal ${actor.hand.length - MAX_HAND_SIZE} kartu agar tersisa ${MAX_HAND_SIZE} kartu`);
    }

    for (const id of cardIds) {
      if (!actor.hand.some((c) => c.id === id)) {
        return errorResult(state, 'Kartu buangan tidak ada di tanganmu');
      }
    }

    for (const id of cardIds) {
      const removed = removeHandCard(actor, id);
      if (removed) state.discardPile.push(removed);
    }

    state.lastLog = `Membuang ${cardIds.length} kartu kelebihan`;
    const events: GameEvent[] = [];

    if (actor.hand.length <= MAX_HAND_SIZE) {
      advanceTurn(state, events);
    } else {
      events.push({ type: 'jkUpdate', data: { log: state.lastLog } });
    }
    return { newState: { ...state }, events };
  }

  private handleEndTurn(
    state: JuraganKotaState,
    playerId: string,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    const check = this.assertPlayTurn(state, playerId, false);
    if ('error' in check) return errorResult(state, check.error);

    state.lastLog = 'Giliran berakhir';
    const events: GameEvent[] = [];
    finishCurrentTurnOrDiscard(state, events);
    return { newState: { ...state }, events };
  }

  private handlePass(
    state: JuraganKotaState,
    playerId: string,
  ): { newState: JuraganKotaState; events: GameEvent[] } {
    if (state.phase === 'actionPending' && state.pendingAction) {
      const responderId = getActiveResponderId(state.pendingAction);
      if (!responderId) {
        const events: GameEvent[] = [];
        afterPlayOrPendingResolved(state, events, true);
        return { newState: { ...state }, events };
      }
      if (responderId !== playerId) {
        return errorResult(state, 'Bukan giliranmu!');
      }
      if (state.pendingAction.tolakChain || state.pendingAction.kind !== 'pay') {
        return this.handleRespondAccept(state, responderId);
      }
      const responder = findPlayer(state, responderId);
      if (!responder) return errorResult(state, 'Pemain tidak ditemukan');
      const autoIds = selectAutoPaymentCardIds(responder, state.pendingAction.amount ?? 0);
      return this.handleRespondPay(state, responderId, { cardIds: autoIds });
    }

    if (state.phase === 'play' || state.phase === 'discard') {
      const actor = state.players[state.currentTurn];
      if (!actor || actor.id !== playerId) {
        return errorResult(state, 'Bukan giliranmu!');
      }
      if (actor.hand.length > MAX_HAND_SIZE) {
        const excess = actor.hand.length - MAX_HAND_SIZE;
        const discardWeight = (c: JuraganCard) => (c.type === 'wildcard' ? 99 : c.value);
        const toDrop = [...actor.hand]
          .sort((a, b) => discardWeight(a) - discardWeight(b))
          .slice(0, excess)
          .map((c) => c.id);
        for (const id of toDrop) {
          const removed = removeHandCard(actor, id);
          if (removed) state.discardPile.push(removed);
        }
      }
      state.lastLog = 'Waktu habis — giliran dilewati';
      const events: GameEvent[] = [];
      advanceTurn(state, events);
      return { newState: { ...state }, events };
    }

    return errorResult(state, 'Tidak dapat melewati giliran pada fase ini');
  }
}
