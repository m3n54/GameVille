import type {
  DistrictSet,
  JuraganCard,
  JuraganKotaView,
  JuraganPendingAction,
  JuraganPlayerView,
} from '../../types';
import type { JuraganKotaState } from './rules';

function cloneCard(card: JuraganCard): JuraganCard {
  return card.colors ? { ...card, colors: [...card.colors] } : { ...card };
}

function cloneSet(set: DistrictSet): DistrictSet {
  return {
    color: set.color,
    cards: set.cards.map(cloneCard),
  };
}

function clonePendingAction(pending: JuraganPendingAction | null): JuraganPendingAction | null {
  if (!pending) return null;
  return {
    ...pending,
    targetPlayerIds: [...pending.targetPlayerIds],
    respondedPlayerIds: [...pending.respondedPlayerIds],
    tolakChain: pending.tolakChain ? { ...pending.tolakChain } : pending.tolakChain,
  };
}

function buildView(state: JuraganKotaState, handOwnerId: string | null): JuraganKotaView {
  const players: JuraganPlayerView[] = state.players.map((p) => {
    const view: JuraganPlayerView = {
      id: p.id,
      handCount: p.hand.length,
      bank: p.bank.map(cloneCard),
      properties: p.properties.map(cloneSet),
    };
    if (handOwnerId !== null && p.id === handOwnerId) {
      view.hand = p.hand.map(cloneCard);
    }
    return view;
  });

  const discardTop =
    state.discardPile.length > 0
      ? cloneCard(state.discardPile[state.discardPile.length - 1]!)
      : null;

  return {
    players,
    deckCount: state.deck.length,
    discardCount: state.discardPile.length,
    discardTop,
    currentTurn: state.currentTurn,
    cardsPlayed: state.cardsPlayed,
    phase: state.phase,
    rentMultiplier: state.rentMultiplier,
    pendingAction: clonePendingAction(state.pendingAction),
    winner: state.winner,
    lastLog: state.lastLog,
  };
}

export function juraganKotaPlayerView(
  state: JuraganKotaState,
  forPlayerId?: string,
): JuraganKotaView {
  const revealAll = state.winner != null;
  if (!revealAll) {
    if (!forPlayerId) {
      throw new Error('juraganKotaPlayerView: forPlayerId is required (anti-cheat projection)');
    }
    if (!state.players.some((p) => p.id === forPlayerId)) {
      throw new Error('juraganKotaPlayerView: unauthorized forPlayerId');
    }
  }
  return buildView(state, forPlayerId ?? null);
}

export function juraganKotaSpectatorView(state: JuraganKotaState): JuraganKotaView {
  return buildView(state, null);
}
