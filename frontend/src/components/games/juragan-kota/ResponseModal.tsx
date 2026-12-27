'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { motion } from 'framer-motion';
import type {
  ClientToServerEvents,
  DistrictColor,
  GameAction,
  JuraganCard,
  JuraganPendingAction,
  JuraganPlayerView,
  Player,
  ServerToClientEvents,
} from '@/types';
import Button from '@/components/ui/Button';
import { formatPlayerLabel } from '@/lib/turnUtils';
import GameCard from './GameCard';
import { DISTRICT_META, isDistrictComplete } from './cardMeta';

export interface ResponseModalProps {
  socket?: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  pendingAction: JuraganPendingAction;
  myPlayer: JuraganPlayerView;
  allPlayersView: readonly JuraganPlayerView[];
  playersMeta: readonly Player[];
  onEmitAction: (action: GameAction) => void;
}

interface PropertyAssetEntry {
  card: JuraganCard;
  color: DistrictColor;
  complete: boolean;
}

function findPropertyCardInPlayer(
  player: JuraganPlayerView | undefined,
  cardId: string | undefined,
): { card: JuraganCard; color: DistrictColor } | null {
  if (!player || !cardId) return null;
  for (const set of player.properties) {
    const found = set.cards.find((c) => c.id === cardId);
    if (found) return { card: found, color: set.color };
  }
  return null;
}

function pickAutoPaymentIds(
  bank: readonly JuraganCard[],
  propertyEntries: readonly PropertyAssetEntry[],
  amount: number,
): string[] {
  if (amount <= 0) return [];
  const bankPaid = [...bank].filter((c) => c.value > 0).sort((a, b) => a.value - b.value);
  const incompleteProps = propertyEntries
    .filter((e) => !e.complete && e.card.value > 0)
    .map((e) => e.card)
    .sort((a, b) => a.value - b.value);
  const completeProps = propertyEntries
    .filter((e) => e.complete && e.card.value > 0)
    .map((e) => e.card)
    .sort((a, b) => a.value - b.value);
  const zeroCards = [
    ...bank.filter((c) => c.value <= 0),
    ...propertyEntries.filter((e) => e.card.value <= 0).map((e) => e.card),
  ];

  const ordered = [...bankPaid, ...incompleteProps, ...completeProps, ...zeroCards];
  const chosen: string[] = [];
  let sum = 0;
  for (const card of ordered) {
    if (sum >= amount) break;
    chosen.push(card.id);
    sum += card.value;
  }
  return chosen;
}

export default function ResponseModal({
  socket,
  pendingAction,
  myPlayer,
  allPlayersView,
  playersMeta,
  onEmitAction,
}: ResponseModalProps) {
  const getPlayerLabel = (playerId: string): string => {
    const meta = playersMeta.find((p) => p.id === playerId);
    return formatPlayerLabel(meta, playerId);
  };

  const hasTolak = useMemo(
    () => (myPlayer.hand ?? []).some((c) => c.type === 'tolak'),
    [myPlayer.hand],
  );

  const propertyEntries = useMemo<PropertyAssetEntry[]>(() => {
    const list: PropertyAssetEntry[] = [];
    for (const set of myPlayer.properties) {
      const complete = isDistrictComplete(set);
      for (const card of set.cards) {
        list.push({ card, color: set.color, complete });
      }
    }
    return list;
  }, [myPlayer.properties]);

  const sortedBank = useMemo(
    () => [...myPlayer.bank].sort((a, b) => a.value - b.value),
    [myPlayer.bank],
  );

  const allAssetMap = useMemo(() => {
    const map = new Map<string, JuraganCard>();
    for (const card of myPlayer.bank) map.set(card.id, card);
    for (const entry of propertyEntries) map.set(entry.card.id, entry.card);
    return map;
  }, [myPlayer.bank, propertyEntries]);

  const allAssetIds = useMemo(() => Array.from(allAssetMap.keys()), [allAssetMap]);

  const totalTableValue = useMemo(() => {
    let sum = 0;
    allAssetMap.forEach((c) => {
      sum += c.value;
    });
    return sum;
  }, [allAssetMap]);

  const amount = pendingAction.amount ?? 0;

  const pendingKey = [
    pendingAction.kind,
    pendingAction.sourcePlayerId,
    pendingAction.cardName,
    amount,
    pendingAction.respondedPlayerIds.join(','),
    pendingAction.tolakChain?.depth ?? 0,
    pendingAction.tolakChain?.responderId ?? '',
    pendingAction.targetCardId ?? '',
    pendingAction.targetColor ?? '',
  ].join('|');

  const computeInitialSelection = () =>
    !pendingAction.tolakChain &&
    pendingAction.kind === 'pay' &&
    allAssetIds.length > 0 &&
    totalTableValue < amount
      ? allAssetIds
      : [];

  const initialSelectionRef = useRef(computeInitialSelection);
  initialSelectionRef.current = computeInitialSelection;

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    computeInitialSelection(),
  );
  const [submitting, setSubmitting] = useState(false);

  // Reset selected payment cards & submit lock when the pending action transitions
  const prevPendingKeyRef = useRef(pendingKey);
  useEffect(() => {
    if (prevPendingKeyRef.current === pendingKey) return;
    prevPendingKeyRef.current = pendingKey;
    setSelectedIds(initialSelectionRef.current());
    setSubmitting(false);
  }, [pendingKey]);

  // Release submit lock if server rejects the response with room:error
  useEffect(() => {
    if (!socket) return;
    const handleRoomError = () => {
      setSubmitting(false);
    };
    socket.on('room:error', handleRoomError);
    return () => {
      socket.off('room:error', handleRoomError);
    };
  }, [socket]);

  const emitResponse = (action: GameAction) => {
    if (submitting) return;
    setSubmitting(true);
    onEmitAction(action);
  };

  // Prune any selected IDs that are no longer owned
  const validSelectedIds = useMemo(
    () => selectedIds.filter((id) => allAssetMap.has(id)),
    [selectedIds, allAssetMap],
  );

  const selectedSet = useMemo(() => new Set(validSelectedIds), [validSelectedIds]);

  const selectedTotal = useMemo(() => {
    let sum = 0;
    for (const id of validSelectedIds) {
      sum += allAssetMap.get(id)?.value ?? 0;
    }
    return sum;
  }, [validSelectedIds, allAssetMap]);

  const toggleAssetCard = (cardId: string) => {
    setSelectedIds((prev) =>
      prev.includes(cardId) ? prev.filter((id) => id !== cardId) : [...prev, cardId],
    );
  };

  const sourceLabel = getPlayerLabel(pendingAction.sourcePlayerId);
  const sourcePlayerView = allPlayersView.find(
    (p) => p.id === pendingAction.sourcePlayerId,
  );

  // Branch 1: Tolak Mentah! chain response
  if (pendingAction.tolakChain) {
    const chain = pendingAction.tolakChain;
    const isOddDepth = chain.depth % 2 === 1;
    const initiatorLabel = getPlayerLabel(chain.initiatorTargetId);

    return (
      <div
        className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="jk-response-modal-title"
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.94, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          className="w-full max-w-md rounded-cute bg-white border-2 border-sky-200 shadow-xl p-5 space-y-4"
        >
          <div className="rounded-xl bg-sky-50 border border-sky-200 p-3.5 text-center space-y-1">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-sky-200/80 text-sky-900 text-[11px] font-black">
              🛡️ Rantai Tolak ×{chain.depth}
            </span>
            <h2
              id="jk-response-modal-title"
              className="text-lg font-extrabold text-cute-text"
            >
              {isOddDepth ? 'Lawan Menolak Aksimu!' : 'Tolak Mentah! Dibalas!'}
            </h2>
            <p className="text-xs font-semibold text-cute-muted">
              {isOddDepth
                ? `${initiatorLabel} memainkan Tolak Mentah! terhadap ${pendingAction.cardName}.`
                : `${sourceLabel} membalas dengan Tolak Mentah! untuk ${pendingAction.cardName}.`}
            </p>
          </div>

          <p className="text-xs font-semibold text-cute-text bg-cute-bg/80 rounded-xl px-3.5 py-2.5 text-center">
            {isOddDepth
              ? `Jika kamu klik Terima, aksi ${pendingAction.cardName} terhadap ${initiatorLabel} akan dibatalkan.`
              : pendingAction.kind === 'pay'
                ? `Jika kamu klik Terima, kamu tetap wajib membayar tagihan ${amount}M.`
                : `Jika kamu klik Terima, aksi ${pendingAction.cardName} akan langsung berlaku.`}
          </p>

          <div className="space-y-2.5">
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => emitResponse({ type: 'jk:respondAccept' })}
              className="w-full"
            >
              {isOddDepth ? '✅ Terima (Aksi Dibatalkan)' : '✅ Terima'}
            </Button>

            {hasTolak && (
              <Button
                variant="primary"
                disabled={submitting}
                onClick={() => emitResponse({ type: 'jk:respondTolak' })}
                className="w-full"
              >
                ⚔️ Balas Tolak Mentah!
              </Button>
            )}
          </div>
        </motion.div>
      </div>
    );
  }

  // Branch 2: Payment response (rent / tagih / traktir)
  if (pendingAction.kind === 'pay') {
    const allAssetsSelected = validSelectedIds.length === allAssetIds.length;
    const canPay = selectedTotal >= amount || allAssetsSelected;
    const hasZeroAssets = allAssetIds.length === 0;
    const insufficientTotalAssets = !hasZeroAssets && totalTableValue < amount;

    const payButtonLabel = hasZeroAssets
      ? '💸 Bayar Kosong (0M)'
      : insufficientTotalAssets && allAssetsSelected
        ? `💸 Serahkan Semua Aset (${selectedTotal}M)`
        : `💸 Bayar (${selectedTotal}M)`;

    return (
      <div
        className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="jk-response-modal-title"
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.94, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-cute bg-white border-2 border-amber-300 shadow-xl p-5 space-y-4"
        >
          {/* Banner */}
          <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                id="jk-response-modal-title"
                className="text-lg font-extrabold text-cute-text"
              >
                💸 Tagihan {amount}M — {pendingAction.cardName}
              </h2>
              <p className="text-xs font-semibold text-cute-muted">
                {sourceLabel} menagih pembayaran darimu. Pilih kartu dari Bank atau Properti di meja.
              </p>
            </div>
            <div
              className={`px-3 py-1.5 rounded-full text-xs font-black border ${
                canPay
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                  : 'bg-white text-amber-900 border-amber-300'
              }`}
            >
              Terpilih: {selectedTotal}M / {amount}M
            </div>
          </div>

          {hasZeroAssets ? (
            <div className="rounded-xl bg-cute-bg/80 border border-pink-100 p-4 text-center text-xs font-semibold text-cute-muted">
              Kamu tidak memiliki aset di meja (Bank &amp; Properti kosong). Klik tombol di bawah untuk
              melanjutkan.
            </div>
          ) : (
            <>
              {insufficientTotalAssets && (
                <div className="rounded-xl bg-orange-50 border border-orange-200 px-3.5 py-2.5 text-xs font-semibold text-orange-900 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Total asetmu di meja ({totalTableValue}M) kurang dari {amount}M. Kamu wajib
                    menyerahkan seluruh aset ({allAssetIds.length} kartu).
                  </span>
                  {!allAssetsSelected && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds(allAssetIds)}
                      className="px-2.5 py-1 rounded-full bg-orange-500 hover:bg-orange-600 text-white text-[11px] font-extrabold shrink-0"
                    >
                      Pilih Semua Aset
                    </button>
                  )}
                </div>
              )}

              {/* Quick selection toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  {!insufficientTotalAssets && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedIds(
                          pickAutoPaymentIds(myPlayer.bank, propertyEntries, amount),
                        )
                      }
                      className="px-3 py-1 rounded-full bg-pink-50 hover:bg-pink-100 text-pink-800 border border-pink-200 text-xs font-extrabold transition-colors"
                    >
                      ✨ Pilih Otomatis
                    </button>
                  )}
                  {validSelectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="px-3 py-1 rounded-full bg-gray-100 hover:bg-gray-200 text-cute-muted text-xs font-extrabold transition-colors"
                    >
                      ↩️ Reset Pilihan
                    </button>
                  )}
                </div>
                {selectedTotal > amount && (
                  <span className="text-[11px] font-semibold text-amber-700">
                    ℹ️ Pembayaran lebih tidak mendapat kembalian
                  </span>
                )}
              </div>

              {/* Bank cards */}
              <div className="space-y-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
                  💰 Kartu di Bank ({myPlayer.bank.length})
                </h3>
                {myPlayer.bank.length === 0 ? (
                  <p className="text-xs text-cute-muted font-semibold">Bank kosong</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {sortedBank.map((card) => {
                        const isSelected = selectedSet.has(card.id);
                        return (
                          <button
                            key={card.id}
                            type="button"
                            onClick={() => toggleAssetCard(card.id)}
                            aria-pressed={isSelected}
                            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border-2 text-xs font-extrabold transition-all ${
                              isSelected
                                ? 'bg-emerald-500 text-white border-emerald-600 ring-2 ring-emerald-200'
                                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-emerald-200'
                            }`}
                          >
                            <span>💰 {card.value}M</span>
                            {card.type !== 'money' && (
                              <span className="text-[11px] opacity-85">· {card.name}</span>
                            )}
                          </button>
                        );
                      })}
                  </div>
                )}
              </div>

              {/* Property cards */}
              <div className="space-y-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
                  🏘️ Properti di Meja ({propertyEntries.length})
                </h3>
                {propertyEntries.length === 0 ? (
                  <p className="text-xs text-cute-muted font-semibold">
                    Tidak ada properti di meja
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {propertyEntries.map(({ card, color, complete }) => (
                      <GameCard
                        key={card.id}
                        card={card}
                        size="compact"
                        highlightColor={color}
                        selected={selectedSet.has(card.id)}
                        badgeText={complete ? 'Set Lengkap' : undefined}
                        onClick={() => toggleAssetCard(card.id)}
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Action buttons */}
          <div className="flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-pink-100">
            <Button
              disabled={!canPay || submitting}
              onClick={() =>
                emitResponse({
                  type: 'jk:respondPay',
                  payload: { cardIds: validSelectedIds },
                })
              }
              className="flex-1"
            >
              {payButtonLabel}
            </Button>

            {hasTolak && (
              <Button
                variant="secondary"
                disabled={submitting}
                onClick={() => emitResponse({ type: 'jk:respondTolak' })}
                className="flex-1"
              >
                🛡️ Tolak Mentah!
              </Button>
            )}
          </div>
        </motion.div>
      </div>
    );
  }

  // Branch 3: Asset steal / swap / takeover response (sita / tukar / ambilAlih)
  const targetCardInfo = findPropertyCardInPlayer(myPlayer, pendingAction.targetCardId);
  const attackerCardInfo = findPropertyCardInPlayer(
    sourcePlayerView,
    pendingAction.myCardId,
  );
  const targetSetMeta = pendingAction.targetColor
    ? DISTRICT_META[pendingAction.targetColor]
    : null;
  const targetCompleteSet = pendingAction.targetColor
    ? myPlayer.properties.find(
        (s) => s.color === pendingAction.targetColor && isDistrictComplete(s),
      )
    : undefined;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="jk-response-modal-title"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="w-full max-w-lg rounded-cute bg-white border-2 border-rose-300 shadow-xl p-5 space-y-4"
      >
        <div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-center space-y-1">
          <h2
            id="jk-response-modal-title"
            className="text-lg font-extrabold text-cute-text"
          >
            ⚠️ {sourceLabel} Memainkan {pendingAction.cardName}!
          </h2>
          <p className="text-xs font-semibold text-cute-muted">
            {pendingAction.kind === 'sita' &&
              `Ingin menyita propertimu: ${targetCardInfo?.card.name ?? '1 properti'}.`}
            {pendingAction.kind === 'tukar' &&
              `Ingin menukar ${attackerCardInfo?.card.name ?? 'propertinya'} dengan ${targetCardInfo?.card.name ?? 'propertimu'}.`}
            {pendingAction.kind === 'ambilAlih' &&
              `Ingin mengambil alih seluruh set lengkap ${targetSetMeta?.label ?? ''} milikmu!`}
          </p>
        </div>

        {/* Visual preview of affected assets */}
        {pendingAction.kind === 'sita' && targetCardInfo && (
          <div className="flex justify-center">
            <GameCard
              card={targetCardInfo.card}
              size="normal"
              highlightColor={targetCardInfo.color}
              badgeText="Akan Disita"
            />
          </div>
        )}

        {pendingAction.kind === 'tukar' && (attackerCardInfo || targetCardInfo) && (
          <div className="flex items-center justify-center gap-4 flex-wrap">
            {targetCardInfo && (
              <div className="flex flex-col items-center gap-1">
                <span className="text-[11px] font-extrabold text-rose-700">
                  Milikmu (Diberikan)
                </span>
                <GameCard
                  card={targetCardInfo.card}
                  size="compact"
                  highlightColor={targetCardInfo.color}
                />
              </div>
            )}
            <span className="text-2xl font-black text-purple-600" aria-hidden="true">
              ⇄
            </span>
            {attackerCardInfo && (
              <div className="flex flex-col items-center gap-1">
                <span className="text-[11px] font-extrabold text-emerald-700">
                  Milik {sourceLabel} (Diterima)
                </span>
                <GameCard
                  card={attackerCardInfo.card}
                  size="compact"
                  highlightColor={attackerCardInfo.color}
                />
              </div>
            )}
          </div>
        )}

        {pendingAction.kind === 'ambilAlih' && targetSetMeta && (
          <div
            className="rounded-xl border-2 p-3 space-y-2"
            style={{
              backgroundColor: targetSetMeta.lightHex,
              borderColor: targetSetMeta.hex,
            }}
          >
            <p
              className="text-xs font-extrabold text-center"
              style={{ color: targetSetMeta.textHex }}
            >
              {targetSetMeta.emoji} {targetSetMeta.label} — Set Lengkap ★
            </p>
            {targetCompleteSet && (
              <div className="flex flex-wrap justify-center gap-2">
                {targetCompleteSet.cards.map((c) => (
                  <GameCard
                    key={c.id}
                    card={c}
                    size="compact"
                    highlightColor={targetSetMeta.color}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2.5 pt-2 border-t border-pink-100">
          <Button
            variant={hasTolak ? 'secondary' : 'primary'}
            disabled={submitting}
            onClick={() => emitResponse({ type: 'jk:respondAccept' })}
            className="flex-1"
          >
            ✅ Terima
          </Button>
          {hasTolak && (
            <Button
              variant="primary"
              disabled={submitting}
              onClick={() => emitResponse({ type: 'jk:respondTolak' })}
              className="flex-1"
            >
              🛡️ Tolak Mentah!
            </Button>
          )}
        </div>
      </motion.div>
    </div>
  );
}
