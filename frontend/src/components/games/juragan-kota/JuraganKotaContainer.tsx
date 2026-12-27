'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { AnimatePresence, motion } from 'framer-motion';
import type {
  ClientToServerEvents,
  DistrictColor,
  GameAction,
  JuraganCard,
  JuraganKotaView,
  Player,
  ServerToClientEvents,
} from '@/types';
import Button from '@/components/ui/Button';
import { formatPlayerLabel } from '@/lib/turnUtils';
import GameCard from './GameCard';
import PlayerTablePanel from './PlayerTablePanel';
import ActionModal from './ActionModal';
import ResponseModal from './ResponseModal';
import DiscardModal from './DiscardModal';
import {
  ALL_DISTRICTS,
  DISTRICT_META,
  getWaitingResponderId,
} from './cardMeta';

interface Props {
  socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  state: JuraganKotaView | null;
  myId?: string | null;
  players?: Player[];
  isSpectator?: boolean;
}

interface WildcardMoveTarget {
  card: JuraganCard;
  currentColor: DistrictColor;
}

export default function JuraganKotaContainer({
  socket,
  state: initial,
  myId: myIdProp,
  players = [],
  isSpectator = false,
}: Props) {
  const [view, setView] = useState<JuraganKotaView | null>(initial);
  const [selectedHandCardId, setSelectedHandCardId] = useState<string | null>(null);
  const [wildcardMoveTarget, setWildcardMoveTarget] =
    useState<WildcardMoveTarget | null>(null);

  // Hydrate if initial prop arrives after first mount while view is still empty
  useEffect(() => {
    if (initial && !view) {
      setView(initial);
    }
  }, [initial, view]);

  // Listen for authoritative game:state updates using named handler cleanup
  useEffect(() => {
    if (!socket) return;

    const handleState = (nextState: unknown) => {
      setView(nextState as JuraganKotaView);
    };

    socket.on('game:state', handleState);
    return () => {
      socket.off('game:state', handleState);
    };
  }, [socket]);

  const effectiveMyId = isSpectator ? null : (myIdProp ?? socket.id ?? null);

  const emitAction = useCallback(
    (action: GameAction) => {
      if (isSpectator) return;
      socket.emit('game:action', action);
    },
    [socket, isSpectator],
  );

  const currentTurnPlayer = view ? (view.players[view.currentTurn] ?? null) : null;
  const waitingResponderId = view ? getWaitingResponderId(view) : null;

  const isGameActive = view != null && view.winner == null && view.phase !== 'finished';
  const isMyTurn =
    !isSpectator && isGameActive && currentTurnPlayer?.id === effectiveMyId;
  const canPlayCards =
    isMyTurn && view?.phase === 'play' && (view?.cardsPlayed ?? 0) < 3;
  const canMoveWildcards = isMyTurn && view?.phase === 'play';
  const canEndTurn = isMyTurn && view?.phase === 'play';
  const isMyPendingResponse =
    !isSpectator &&
    isGameActive &&
    view?.phase === 'actionPending' &&
    waitingResponderId === effectiveMyId;
  const isMyDiscard =
    !isSpectator &&
    isGameActive &&
    view?.phase === 'discard' &&
    currentTurnPlayer?.id === effectiveMyId;

  const myPlayer = useMemo(() => {
    if (!view || !effectiveMyId) return null;
    return view.players.find((p) => p.id === effectiveMyId) ?? null;
  }, [view, effectiveMyId]);

  const opponents = useMemo(() => {
    if (!view) return [];
    if (isSpectator || !effectiveMyId) return view.players;
    return view.players.filter((p) => p.id !== effectiveMyId);
  }, [view, isSpectator, effectiveMyId]);

  const myHand = useMemo(() => myPlayer?.hand ?? [], [myPlayer]);

  const selectedHandCard = useMemo(() => {
    if (!canPlayCards || !selectedHandCardId) return null;
    return myHand.find((c) => c.id === selectedHandCardId) ?? null;
  }, [canPlayCards, selectedHandCardId, myHand]);

  // Verify the wildcard being moved is still on our table in that color
  const activeWildcardMove = useMemo(() => {
    if (!canMoveWildcards || !wildcardMoveTarget || !myPlayer) return null;
    const stillPresent = myPlayer.properties.some(
      (s) =>
        s.color === wildcardMoveTarget.currentColor &&
        s.cards.some((c) => c.id === wildcardMoveTarget.card.id),
    );
    return stillPresent ? wildcardMoveTarget : null;
  }, [canMoveWildcards, wildcardMoveTarget, myPlayer]);

  // Clear local modal state whenever play eligibility ends
  useEffect(() => {
    if (!canPlayCards && selectedHandCardId) {
      setSelectedHandCardId(null);
    }
  }, [canPlayCards, selectedHandCardId]);

  useEffect(() => {
    if (!canMoveWildcards && wildcardMoveTarget) {
      setWildcardMoveTarget(null);
    }
  }, [canMoveWildcards, wildcardMoveTarget]);

  // Escape closes the wildcard move modal
  useEffect(() => {
    if (!activeWildcardMove) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWildcardMoveTarget(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeWildcardMove]);

  const handleCloseActionModal = useCallback(() => {
    setSelectedHandCardId(null);
  }, []);

  const handleMoveWildcard = useCallback(
    (card: JuraganCard, currentColor: DistrictColor) => {
      setWildcardMoveTarget({ card, currentColor });
    },
    [],
  );

  if (!view) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-cute-muted text-xl font-bold">Memuat Juragan Kota...</p>
      </div>
    );
  }

  const getPlayerMeta = (playerId: string) => players.find((p) => p.id === playerId);
  const getPlayerLabel = (playerId: string) =>
    formatPlayerLabel(getPlayerMeta(playerId), playerId);

  const currentTurnLabel = currentTurnPlayer
    ? getPlayerLabel(currentTurnPlayer.id)
    : 'Pemain';
  const waitingLabel = waitingResponderId
    ? getPlayerLabel(waitingResponderId)
    : null;

  const wildcardDestinationColors = activeWildcardMove
    ? (activeWildcardMove.card.colors && activeWildcardMove.card.colors.length > 0
        ? activeWildcardMove.card.colors
        : ALL_DISTRICTS
      ).filter((c) => c !== activeWildcardMove.currentColor)
    : [];

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      {/* Top Status Bar */}
      <div className="rounded-cute bg-white/95 border-2 border-pink-100 shadow-soft p-3 sm:p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Game Title + Deck, Discard & Action counters */}
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold">
            <h2 className="text-sm font-extrabold text-cute-text mr-1">
              🏙️ Juragan Kota
            </h2>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200">
              🃏 Dek: {view.deckCount}
            </span>

            <span
              title={
                view.discardTop
                  ? `Kartu teratas buangan: ${view.discardTop.name}`
                  : 'Tumpukan buangan kosong'
              }
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-pink-50 text-pink-800 border border-pink-200 max-w-[220px]"
            >
              <span>🗑️ Buangan:</span>
              <span className="truncate">
                {view.discardTop
                  ? `${view.discardTop.name} (${view.discardCount})`
                  : 'Kosong'}
              </span>
            </span>

            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-purple-50 text-purple-800 border border-purple-200">
              ⚡ Aksi {view.cardsPlayed}/3
            </span>

            {view.rentMultiplier > 1 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 border border-amber-300 animate-pulse">
                🔥 Sewa {view.rentMultiplier}×
              </span>
            )}

            {view.phase === 'actionPending' && waitingLabel && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-300">
                ⏳ Menunggu respon {waitingLabel}
              </span>
            )}
          </div>

          {/* End Turn Button (hidden in spectator mode) */}
          {!isSpectator && (
            <Button
              size="sm"
              variant={canEndTurn ? 'primary' : 'ghost'}
              disabled={!canEndTurn}
              onClick={() => emitAction({ type: 'jk:endTurn' })}
              className="border border-pink-200 shrink-0"
            >
              ⏭️ Akhiri Giliran
            </Button>
          )}
        </div>

        {/* Last Log Pill */}
        {view.lastLog && (
          <div className="flex items-center gap-2 rounded-xl bg-cute-bg/80 border border-pink-100 px-3 py-1.5 text-xs font-bold text-cute-text">
            <span aria-hidden="true">📜</span>
            <span className="truncate">{view.lastLog}</span>
          </div>
        )}
      </div>

      {/* Main Table Area */}
      {isSpectator ? (
        /* Spectator view: symmetric grid of all players, zero personal hand controls */
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {view.players.map((pView) => (
            <PlayerTablePanel
              key={pView.id}
              playerView={pView}
              playerMeta={getPlayerMeta(pView.id)}
              isMe={false}
              isActiveTurn={
                isGameActive &&
                view.phase !== 'actionPending' &&
                currentTurnPlayer?.id === pView.id
              }
              isWaitingResponder={
                isGameActive &&
                view.phase === 'actionPending' &&
                waitingResponderId === pView.id
              }
              canMoveWildcards={false}
            />
          ))}
        </div>
      ) : (
        <>
          {/* Opponents Grid */}
          <div
            className={`grid gap-4 ${
              opponents.length <= 1
                ? 'grid-cols-1'
                : 'grid-cols-1 xl:grid-cols-2'
            }`}
          >
            {opponents.map((oppView) => (
              <PlayerTablePanel
                key={oppView.id}
                playerView={oppView}
                playerMeta={getPlayerMeta(oppView.id)}
                isMe={false}
                isActiveTurn={
                  isGameActive &&
                  view.phase !== 'actionPending' &&
                  currentTurnPlayer?.id === oppView.id
                }
                isWaitingResponder={
                  isGameActive &&
                  view.phase === 'actionPending' &&
                  waitingResponderId === oppView.id
                }
                canMoveWildcards={false}
              />
            ))}
          </div>

          {/* Own Table Panel */}
          {myPlayer && (
            <PlayerTablePanel
              playerView={myPlayer}
              playerMeta={getPlayerMeta(myPlayer.id)}
              isMe
              isActiveTurn={
                isGameActive &&
                view.phase !== 'actionPending' &&
                currentTurnPlayer?.id === myPlayer.id
              }
              isWaitingResponder={
                isGameActive &&
                view.phase === 'actionPending' &&
                waitingResponderId === myPlayer.id
              }
              canMoveWildcards={canMoveWildcards}
              onMoveWildcard={handleMoveWildcard}
            />
          )}

          {/* Personal Hand Bar */}
          {myPlayer && (
            <section
              aria-label="Kartu di Tanganmu"
              className={`rounded-cute bg-white/95 border-2 p-3 sm:p-4 shadow-soft transition-colors ${
                canPlayCards ? 'border-primary/70' : 'border-pink-100'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-extrabold text-cute-text">
                    🃏 Kartu di Tangan ({myHand.length})
                  </h2>
                  {myHand.length > 7 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-black">
                      Batas akhir giliran: 7
                    </span>
                  )}
                </div>

                <p className="text-xs font-bold text-cute-muted">
                  {!isGameActive
                    ? 'Permainan selesai'
                    : isMyPendingResponse
                      ? '⚡ Selesaikan respon aksi yang menunggu'
                      : isMyDiscard
                        ? '🗑️ Buang kelebihan kartu hingga tersisa 7'
                        : canPlayCards
                          ? `Klik kartu untuk dimainkan (${3 - view.cardsPlayed} aksi tersisa)`
                          : isMyTurn
                            ? 'Batas aksi giliran ini selesai'
                            : `Menunggu giliran ${currentTurnLabel}...`}
                </p>
              </div>

              {myHand.length === 0 ? (
                <p className="text-xs font-semibold text-cute-muted text-center py-6 bg-cute-bg/60 rounded-xl border border-dashed border-pink-100">
                  Tangan kosong — kamu akan mengambil 5 kartu di awal giliran berikutnya!
                </p>
              ) : (
                <div className="flex items-stretch gap-2.5 overflow-x-auto pb-2 pt-1">
                  {myHand.map((card) => (
                    <div key={card.id} className="shrink-0">
                      <GameCard
                        card={card}
                        size="normal"
                        selected={selectedHandCard?.id === card.id}
                        disabled={!canPlayCards}
                        onClick={
                          canPlayCards
                            ? () => setSelectedHandCardId(card.id)
                            : undefined
                        }
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* Interactive Modals (strictly hidden for spectators) */}
      <AnimatePresence>
        {!isSpectator && canPlayCards && selectedHandCard && myPlayer && (
          <ActionModal
            key={selectedHandCard.id}
            card={selectedHandCard}
            myPlayer={myPlayer}
            opponents={opponents}
            playersMeta={players}
            rentMultiplier={view.rentMultiplier}
            onEmitAction={emitAction}
            onClose={handleCloseActionModal}
          />
        )}

        {isMyPendingResponse && view.pendingAction && myPlayer && (
          <ResponseModal
            key="jk-response-modal"
            socket={socket}
            pendingAction={view.pendingAction}
            myPlayer={myPlayer}
            allPlayersView={view.players}
            playersMeta={players}
            onEmitAction={emitAction}
          />
        )}

        {isMyDiscard && myPlayer && myHand.length > 7 && (
          <DiscardModal
            key="jk-discard-modal"
            socket={socket}
            hand={myHand}
            onDiscard={(cardIds) =>
              emitAction({ type: 'jk:discard', payload: { cardIds } })
            }
          />
        )}

        {!isSpectator && activeWildcardMove && (
          <div
            key="jk-wildcard-move-modal"
            className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => setWildcardMoveTarget(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="jk-wildcard-move-title"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 12 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-cute bg-white border-2 border-purple-200 shadow-xl p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2
                    id="jk-wildcard-move-title"
                    className="text-base font-extrabold text-cute-text"
                  >
                    🔄 Pindahkan {activeWildcardMove.card.name}
                  </h2>
                  <p className="text-xs font-semibold text-cute-muted mt-0.5">
                    Dari{' '}
                    <strong>
                      {DISTRICT_META[activeWildcardMove.currentColor].label}
                    </strong>{' '}
                    · Gratis (tidak mengurangi jatah 3 aksi)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setWildcardMoveTarget(null)}
                  aria-label="Tutup modal pindah wildcard"
                  className="w-8 h-8 rounded-full bg-purple-50 hover:bg-purple-100 text-purple-800 font-extrabold text-sm flex items-center justify-center shrink-0"
                >
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {wildcardDestinationColors.map((toColor) => {
                  const meta = DISTRICT_META[toColor];
                  return (
                    <button
                      key={toColor}
                      type="button"
                      onClick={() => {
                        emitAction({
                          type: 'jk:moveWildcard',
                          payload: {
                            cardId: activeWildcardMove.card.id,
                            toColor,
                          },
                        });
                        setWildcardMoveTarget(null);
                      }}
                      className="flex items-center gap-2 px-3 py-2.5 rounded-xl border-2 text-xs font-extrabold transition-all hover:scale-[1.02] active:scale-[0.98]"
                      style={{
                        backgroundColor: meta.lightHex,
                        borderColor: meta.hex,
                        color: meta.textHex,
                      }}
                    >
                      <span>{meta.emoji}</span>
                      <span className="truncate">{meta.label}</span>
                    </button>
                  );
                })}
              </div>

              <Button
                variant="ghost"
                size="sm"
                onClick={() => setWildcardMoveTarget(null)}
                className="w-full"
              >
                Batal
              </Button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
