'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type {
  DistrictColor,
  GameAction,
  JuraganCard,
  JuraganPlayerView,
  Player,
} from '@/types';
import Button from '@/components/ui/Button';
import { formatPlayerLabel } from '@/lib/turnUtils';
import GameCard from './GameCard';
import {
  ALL_DISTRICTS,
  CARD_ACTION_META,
  DISTRICT_META,
  calcDistrictRent,
  getCardPlayModes,
  isDistrictComplete,
} from './cardMeta';

export interface ActionModalProps {
  card: JuraganCard;
  myPlayer: JuraganPlayerView;
  opponents: JuraganPlayerView[];
  playersMeta: readonly Player[];
  rentMultiplier: number;
  onEmitAction: (action: GameAction) => void;
  onClose: () => void;
}

interface PropertyCardOption {
  card: JuraganCard;
  color: DistrictColor;
}

function getIncompletePropertyCards(player: JuraganPlayerView): PropertyCardOption[] {
  const result: PropertyCardOption[] = [];
  for (const set of player.properties) {
    if (isDistrictComplete(set)) continue;
    for (const c of set.cards) {
      result.push({ card: c, color: set.color });
    }
  }
  return result;
}

function getCompleteDistrictColors(player: JuraganPlayerView): DistrictColor[] {
  const seen = new Set<DistrictColor>();
  for (const set of player.properties) {
    if (isDistrictComplete(set)) {
      seen.add(set.color);
    }
  }
  return Array.from(seen);
}

function getMaxRentForColor(
  player: JuraganPlayerView,
  color: DistrictColor,
  rentMultiplier: number,
): number {
  const matching = player.properties.filter(
    (s) => s.color === color && s.cards.length > 0,
  );
  if (matching.length === 0) return 0;
  const baseRent = Math.max(...matching.map((s) => calcDistrictRent(s)));
  return baseRent * rentMultiplier;
}

function getDistrictProgressLabel(
  player: JuraganPlayerView,
  color: DistrictColor,
): string {
  const required = DISTRICT_META[color].required;
  const incomplete = player.properties.find(
    (s) => s.color === color && !isDistrictComplete(s),
  );
  if (incomplete) {
    return `${incomplete.cards.length}/${required}`;
  }
  const hasComplete = player.properties.some(
    (s) => s.color === color && isDistrictComplete(s),
  );
  return hasComplete ? `Set baru (0/${required})` : `0/${required}`;
}

export default function ActionModal({
  card,
  myPlayer,
  opponents,
  playersMeta,
  rentMultiplier,
  onEmitAction,
  onClose,
}: ActionModalProps) {
  const { canBank, canProperty, canAction } = getCardPlayModes(card);
  const actionMeta = CARD_ACTION_META[card.type];

  const myIncompleteCards = useMemo(
    () => getIncompletePropertyCards(myPlayer),
    [myPlayer],
  );

  const opponentDetails = useMemo(
    () =>
      opponents.map((opp) => ({
        player: opp,
        label: formatPlayerLabel(
          playersMeta.find((p) => p.id === opp.id),
          opp.id,
        ),
        incompleteCards: getIncompletePropertyCards(opp),
        completeColors: getCompleteDistrictColors(opp),
      })),
    [opponents, playersMeta],
  );

  const ownedRentColors = useMemo(() => {
    const allowed: readonly DistrictColor[] =
      card.type === 'rentDual'
        ? (card.colors ?? [])
        : card.colors && card.colors.length > 0
          ? card.colors
          : ALL_DISTRICTS;
    return allowed.filter(
      (c) => getMaxRentForColor(myPlayer, c, rentMultiplier) > 0,
    );
  }, [card.colors, card.type, myPlayer, rentMultiplier]);

  const computeDefaults = () => {
    const defaultColor = ownedRentColors.length === 1 ? ownedRentColors[0]! : null;
    let defaultOpponentId: string | null = null;
    let defaultTargetColor: DistrictColor | null = null;

    if (card.type === 'tagih' || card.type === 'rentWild') {
      defaultOpponentId = opponents.length === 1 ? opponents[0]!.id : null;
    } else if (card.type === 'sita' || card.type === 'tukar') {
      const eligible = opponentDetails.filter((o) => o.incompleteCards.length > 0);
      defaultOpponentId = eligible.length === 1 ? eligible[0]!.player.id : null;
    } else if (card.type === 'ambilAlih') {
      const eligible = opponentDetails.filter((o) => o.completeColors.length > 0);
      if (eligible.length === 1) {
        defaultOpponentId = eligible[0]!.player.id;
        defaultTargetColor =
          eligible[0]!.completeColors.length === 1
            ? eligible[0]!.completeColors[0]!
            : null;
      }
    }

    return { defaultColor, defaultOpponentId, defaultTargetColor };
  };

  const defaultsRef = useRef(computeDefaults);
  defaultsRef.current = computeDefaults;

  const [selectedColor, setSelectedColor] = useState<DistrictColor | null>(
    () => computeDefaults().defaultColor,
  );
  const [selectedOpponentId, setSelectedOpponentId] = useState<string | null>(
    () => computeDefaults().defaultOpponentId,
  );
  const [selectedTargetCardId, setSelectedTargetCardId] = useState<string | null>(null);
  const [selectedMyCardId, setSelectedMyCardId] = useState<string | null>(null);
  const [selectedTargetColor, setSelectedTargetColor] = useState<DistrictColor | null>(
    () => computeDefaults().defaultTargetColor,
  );

  // Reset modal selections cleanly only when card.id changes (not on unrelated re-renders)
  const prevCardIdRef = useRef(card.id);
  useEffect(() => {
    if (prevCardIdRef.current === card.id) return;
    prevCardIdRef.current = card.id;
    const { defaultColor, defaultOpponentId, defaultTargetColor } = defaultsRef.current();
    setSelectedColor(defaultColor);
    setSelectedOpponentId(defaultOpponentId);
    setSelectedTargetCardId(null);
    setSelectedMyCardId(null);
    setSelectedTargetColor(defaultTargetColor);
  }, [card.id]);

  const dialogRef = useRef<HTMLDivElement>(null);

  // Move keyboard focus into the dialog immediately on mount
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const activeOpponent = opponentDetails.find(
    (o) => o.player.id === selectedOpponentId,
  );

  const handleSelectOpponent = (oppId: string) => {
    setSelectedOpponentId(oppId);
    setSelectedTargetCardId(null);
    if (card.type === 'ambilAlih') {
      const opp = opponentDetails.find((o) => o.player.id === oppId);
      setSelectedTargetColor(
        opp && opp.completeColors.length === 1 ? opp.completeColors[0]! : null,
      );
    } else {
      setSelectedTargetColor(null);
    }
  };

  const emitAndClose = (action: GameAction) => {
    onEmitAction(action);
    onClose();
  };

  const renderPropertySection = () => {
    if (!canProperty) return null;

    if (card.type === 'property') {
      const color = card.colors?.[0];
      if (!color) return null;
      const meta = DISTRICT_META[color];
      const progress = getDistrictProgressLabel(myPlayer, color);
      return (
        <div className="space-y-2">
          <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
            Pasang ke Meja
          </p>
          <Button
            onClick={() =>
              emitAndClose({
                type: 'jk:playProperty',
                payload: { cardId: card.id, color },
              })
            }
            className="w-full gap-2"
          >
            <span>{meta.emoji}</span>
            <span>
              Pasang ke {meta.label} ({progress})
            </span>
          </Button>
        </div>
      );
    }

    const allowedColors: readonly DistrictColor[] =
      card.colors && card.colors.length > 0 ? card.colors : ALL_DISTRICTS;

    return (
      <div className="space-y-2">
        <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
          🏘️ Pasang Distrik (Pilih Warna Wildcard)
        </p>
        <div className="grid grid-cols-2 gap-2">
          {allowedColors.map((color) => {
            const meta = DISTRICT_META[color];
            const progress = getDistrictProgressLabel(myPlayer, color);
            return (
              <button
                key={color}
                type="button"
                onClick={() =>
                  emitAndClose({
                    type: 'jk:playProperty',
                    payload: { cardId: card.id, color },
                  })
                }
                className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border-2 text-left transition-all hover:scale-[1.02] active:scale-[0.98] shadow-sm"
                style={{
                  backgroundColor: meta.lightHex,
                  borderColor: meta.hex,
                  color: meta.textHex,
                }}
              >
                <span className="flex items-center gap-1.5 font-extrabold text-xs truncate">
                  <span>{meta.emoji}</span>
                  <span className="truncate">{meta.shortLabel}</span>
                </span>
                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-white/80 shrink-0">
                  {progress}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderOpponentPicker = (
    filterMode: 'all' | 'hasIncomplete' | 'hasComplete',
  ) => (
    <div className="space-y-1.5">
      <p className="text-xs font-extrabold text-cute-text">Pilih Target Lawan:</p>
      <div className="flex flex-wrap gap-2">
        {opponentDetails.map((opp) => {
          const disabled =
            (filterMode === 'hasIncomplete' && opp.incompleteCards.length === 0) ||
            (filterMode === 'hasComplete' && opp.completeColors.length === 0);
          const isSelected = selectedOpponentId === opp.player.id;
          return (
            <button
              key={opp.player.id}
              type="button"
              disabled={disabled}
              onClick={() => handleSelectOpponent(opp.player.id)}
              className={`px-3 py-2 rounded-xl border-2 text-xs font-extrabold transition-all ${
                disabled
                  ? 'border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed'
                  : isSelected
                    ? 'border-primary bg-pink-50 text-pink-800 ring-2 ring-primary/30'
                    : 'border-pink-100 bg-white text-cute-text hover:border-primary/60'
              }`}
            >
              <span>{opp.label}</span>
              {disabled && (
                <span className="block text-[10px] font-semibold text-gray-400">
                  {filterMode === 'hasComplete'
                    ? 'Belum ada set lengkap'
                    : 'Tidak ada properti bebas'}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderActionSection = () => {
    if (!canAction) return null;

    switch (card.type) {
      case 'draw2':
        return (
          <div className="space-y-2">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Pakai Aksi
            </p>
            <Button
              onClick={() =>
                emitAndClose({
                  type: 'jk:playAction',
                  payload: { cardId: card.id },
                })
              }
              className="w-full"
            >
              🃏 Ambil +2 Kartu dari Dek
            </Button>
          </div>
        );

      case 'doubleRent': {
        const nextMultiplier = Math.min(4, rentMultiplier * 2);
        return (
          <div className="space-y-2">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Pakai Aksi
            </p>
            <Button
              onClick={() =>
                emitAndClose({
                  type: 'jk:playAction',
                  payload: { cardId: card.id },
                })
              }
              className="w-full"
            >
              ✖️2 Gandakan Sewa Berikutnya (×{nextMultiplier})
            </Button>
          </div>
        );
      }

      case 'traktir':
        return (
          <div className="space-y-2">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Pakai Aksi
            </p>
            <Button
              disabled={opponents.length === 0}
              onClick={() =>
                emitAndClose({
                  type: 'jk:playAction',
                  payload: { cardId: card.id },
                })
              }
              className="w-full"
            >
              🎉 Tagih 2M ke Semua Lawan ({opponents.length} pemain)
            </Button>
          </div>
        );

      case 'tagih':
        return (
          <div className="space-y-3">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Pakai Aksi — Tagih 5M
            </p>
            {renderOpponentPicker('all')}
            <Button
              disabled={!activeOpponent}
              onClick={() =>
                activeOpponent &&
                emitAndClose({
                  type: 'jk:playAction',
                  payload: { cardId: card.id, targetPlayerId: activeOpponent.player.id },
                })
              }
              className="w-full"
            >
              💸 Tagih 5M
              {activeOpponent ? ` ke ${activeOpponent.label}` : ''}
            </Button>
          </div>
        );

      case 'rentDual': {
        const dualColors = card.colors ?? [];
        const selectedRent = selectedColor
          ? getMaxRentForColor(myPlayer, selectedColor, rentMultiplier)
          : 0;
        const hasAnyOwned = ownedRentColors.length > 0;

        return (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
                ⚡ Tagih Sewa ke Semua Lawan
              </p>
              {rentMultiplier > 1 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-black">
                  🔥 Pengali ×{rentMultiplier}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {dualColors.map((color) => {
                const meta = DISTRICT_META[color];
                const rent = getMaxRentForColor(myPlayer, color, rentMultiplier);
                const disabled = rent <= 0;
                const isSelected = selectedColor === color;

                return (
                  <button
                    key={color}
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedColor(color)}
                    className={`p-2.5 rounded-xl border-2 text-left transition-all ${
                      disabled
                        ? 'border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed'
                        : isSelected
                          ? 'ring-2 ring-primary/40 shadow-sm'
                          : 'hover:opacity-90'
                    }`}
                    style={
                      disabled
                        ? undefined
                        : {
                            backgroundColor: meta.lightHex,
                            borderColor: isSelected ? '#FF6B9D' : meta.hex,
                            color: meta.textHex,
                          }
                    }
                  >
                    <div className="flex items-center gap-1.5 font-extrabold text-xs">
                      <span>{meta.emoji}</span>
                      <span>{meta.shortLabel}</span>
                    </div>
                    <p className="text-[11px] font-bold mt-1">
                      {disabled ? 'Belum ada properti' : `Sewa ${rent}M`}
                    </p>
                  </button>
                );
              })}
            </div>

            {!hasAnyOwned && (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Belum ada properti di distrik ini — kamu tetap bisa menyimpannya ke Bank.
              </p>
            )}

            <Button
              disabled={!selectedColor || selectedRent <= 0 || opponents.length === 0}
              onClick={() =>
                selectedColor &&
                emitAndClose({
                  type: 'jk:playAction',
                  payload: { cardId: card.id, color: selectedColor },
                })
              }
              className="w-full"
            >
              🏠 Tagih Sewa {selectedRent > 0 ? `${selectedRent}M ` : ''}ke Semua Lawan
            </Button>
          </div>
        );
      }

      case 'rentWild': {
        const selectedRent = selectedColor
          ? getMaxRentForColor(myPlayer, selectedColor, rentMultiplier)
          : 0;
        const hasAnyOwned = ownedRentColors.length > 0;

        return (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
                ⚡ Tagih Sewa Bebas (1 Lawan)
              </p>
              {rentMultiplier > 1 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-black">
                  🔥 Pengali ×{rentMultiplier}
                </span>
              )}
            </div>

            {!hasAnyOwned ? (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Belum ada properti di mejamu untuk ditagih sewa.
              </p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <p className="text-xs font-extrabold text-cute-text">
                    1. Pilih Distrik Milikmu:
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {ownedRentColors.map((color) => {
                      const meta = DISTRICT_META[color];
                      const rent = getMaxRentForColor(myPlayer, color, rentMultiplier);
                      const isSelected = selectedColor === color;
                      return (
                        <button
                          key={color}
                          type="button"
                          onClick={() => setSelectedColor(color)}
                          className={`flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl border-2 text-xs font-extrabold transition-all ${
                            isSelected ? 'ring-2 ring-primary/40 shadow-sm' : ''
                          }`}
                          style={{
                            backgroundColor: meta.lightHex,
                            borderColor: isSelected ? '#FF6B9D' : meta.hex,
                            color: meta.textHex,
                          }}
                        >
                          <span className="truncate">
                            {meta.emoji} {meta.shortLabel}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-full bg-white/85 text-[10px] font-black shrink-0">
                            {rent}M
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {renderOpponentPicker('all')}
              </>
            )}

            <Button
              disabled={!selectedColor || selectedRent <= 0 || !activeOpponent}
              onClick={() =>
                selectedColor &&
                activeOpponent &&
                emitAndClose({
                  type: 'jk:playAction',
                  payload: {
                    cardId: card.id,
                    color: selectedColor,
                    targetPlayerId: activeOpponent.player.id,
                  },
                })
              }
              className="w-full"
            >
              🌆 Tagih Sewa {selectedRent > 0 ? `${selectedRent}M` : ''}
              {activeOpponent ? ` ke ${activeOpponent.label}` : ''}
            </Button>
          </div>
        );
      }

      case 'sita': {
        const anyEligibleOpponent = opponentDetails.some(
          (o) => o.incompleteCards.length > 0,
        );
        const chosenTargetCard = activeOpponent?.incompleteCards.find(
          (c) => c.card.id === selectedTargetCardId,
        );

        return (
          <div className="space-y-3">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Sita 1 Properti Lawan (Set Belum Lengkap)
            </p>

            {!anyEligibleOpponent ? (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Belum ada properti lawan dari set yang belum lengkap.
              </p>
            ) : (
              <>
                {renderOpponentPicker('hasIncomplete')}

                {activeOpponent && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-extrabold text-cute-text">
                      Pilih Properti {activeOpponent.label}:
                    </p>
                    <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto p-1">
                      {activeOpponent.incompleteCards.map(({ card: targetCard, color }) => {
                        const meta = DISTRICT_META[color];
                        const isSelected = selectedTargetCardId === targetCard.id;
                        return (
                          <button
                            key={targetCard.id}
                            type="button"
                            onClick={() => setSelectedTargetCardId(targetCard.id)}
                            className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border-2 text-xs font-extrabold transition-all ${
                              isSelected ? 'ring-2 ring-primary/40 shadow-sm' : ''
                            }`}
                            style={{
                              backgroundColor: meta.lightHex,
                              borderColor: isSelected ? '#FF6B9D' : meta.hex,
                              color: meta.textHex,
                            }}
                          >
                            <span>{meta.emoji}</span>
                            <span>{targetCard.name}</span>
                            <span className="px-1.5 py-0.5 rounded-full bg-white/80 text-[10px] font-black">
                              {targetCard.value}M
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            <Button
              disabled={!activeOpponent || !chosenTargetCard}
              onClick={() =>
                activeOpponent &&
                chosenTargetCard &&
                emitAndClose({
                  type: 'jk:playAction',
                  payload: {
                    cardId: card.id,
                    targetPlayerId: activeOpponent.player.id,
                    targetCardId: chosenTargetCard.card.id,
                  },
                })
              }
              className="w-full"
            >
              🤏 Sita {chosenTargetCard ? chosenTargetCard.card.name : 'Properti'}
            </Button>
          </div>
        );
      }

      case 'tukar': {
        const hasMyIncomplete = myIncompleteCards.length > 0;
        const anyEligibleOpponent = opponentDetails.some(
          (o) => o.incompleteCards.length > 0,
        );
        const validMyCard = myIncompleteCards.find(
          (c) => c.card.id === selectedMyCardId,
        );
        const validTargetCard = activeOpponent?.incompleteCards.find(
          (c) => c.card.id === selectedTargetCardId,
        );

        return (
          <div className="space-y-3">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Tukar Paksa (Set Belum Lengkap)
            </p>

            {!hasMyIncomplete ? (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Kamu belum punya properti dari set yang belum lengkap untuk ditukar.
              </p>
            ) : !anyEligibleOpponent ? (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Belum ada properti lawan dari set yang belum lengkap.
              </p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <p className="text-xs font-extrabold text-cute-text">
                    1. Pilih Propertimu yang Ditukar:
                  </p>
                  <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto p-1">
                    {myIncompleteCards.map(({ card: myCard, color }) => {
                      const meta = DISTRICT_META[color];
                      const isSelected = selectedMyCardId === myCard.id;
                      return (
                        <button
                          key={myCard.id}
                          type="button"
                          onClick={() => setSelectedMyCardId(myCard.id)}
                          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border-2 text-xs font-extrabold transition-all ${
                            isSelected ? 'ring-2 ring-primary/40 shadow-sm' : ''
                          }`}
                          style={{
                            backgroundColor: meta.lightHex,
                            borderColor: isSelected ? '#FF6B9D' : meta.hex,
                            color: meta.textHex,
                          }}
                        >
                          <span>{meta.emoji}</span>
                          <span>{myCard.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {renderOpponentPicker('hasIncomplete')}

                {activeOpponent && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-extrabold text-cute-text">
                      2. Pilih Properti {activeOpponent.label}:
                    </p>
                    <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto p-1">
                      {activeOpponent.incompleteCards.map(({ card: targetCard, color }) => {
                        const meta = DISTRICT_META[color];
                        const isSelected = selectedTargetCardId === targetCard.id;
                        return (
                          <button
                            key={targetCard.id}
                            type="button"
                            onClick={() => setSelectedTargetCardId(targetCard.id)}
                            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border-2 text-xs font-extrabold transition-all ${
                              isSelected ? 'ring-2 ring-primary/40 shadow-sm' : ''
                            }`}
                            style={{
                              backgroundColor: meta.lightHex,
                              borderColor: isSelected ? '#FF6B9D' : meta.hex,
                              color: meta.textHex,
                            }}
                          >
                            <span>{meta.emoji}</span>
                            <span>{targetCard.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            <Button
              disabled={!validMyCard || !activeOpponent || !validTargetCard}
              onClick={() =>
                validMyCard &&
                activeOpponent &&
                validTargetCard &&
                emitAndClose({
                  type: 'jk:playAction',
                  payload: {
                    cardId: card.id,
                    myCardId: validMyCard.card.id,
                    targetPlayerId: activeOpponent.player.id,
                    targetCardId: validTargetCard.card.id,
                  },
                })
              }
              className="w-full"
            >
              🔄 Tukar Properti Sekarang
            </Button>
          </div>
        );
      }

      case 'ambilAlih': {
        const anyEligibleOpponent = opponentDetails.some(
          (o) => o.completeColors.length > 0,
        );
        const validTargetColor =
          selectedTargetColor &&
          activeOpponent?.completeColors.includes(selectedTargetColor)
            ? selectedTargetColor
            : null;

        return (
          <div className="space-y-3">
            <p className="text-xs font-extrabold uppercase tracking-wide text-cute-muted">
              ⚡ Ambil Alih 1 Set Lengkap Lawan
            </p>

            {!anyEligibleOpponent ? (
              <p className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                Belum ada set lengkap lawan yang bisa diambil alih.
              </p>
            ) : (
              <>
                {renderOpponentPicker('hasComplete')}

                {activeOpponent && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-extrabold text-cute-text">
                      Pilih Set Lengkap {activeOpponent.label}:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {activeOpponent.completeColors.map((color) => {
                        const meta = DISTRICT_META[color];
                        const isSelected = selectedTargetColor === color;
                        return (
                          <button
                            key={color}
                            type="button"
                            onClick={() => setSelectedTargetColor(color)}
                            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border-2 text-xs font-extrabold transition-all ${
                              isSelected ? 'ring-2 ring-primary/40 shadow-sm' : ''
                            }`}
                            style={{
                              backgroundColor: meta.lightHex,
                              borderColor: isSelected ? '#FF6B9D' : meta.hex,
                              color: meta.textHex,
                            }}
                          >
                            <span>{meta.emoji}</span>
                            <span>{meta.label} ★</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            <Button
              disabled={!activeOpponent || !validTargetColor}
              onClick={() =>
                activeOpponent &&
                validTargetColor &&
                emitAndClose({
                  type: 'jk:playAction',
                  payload: {
                    cardId: card.id,
                    targetPlayerId: activeOpponent.player.id,
                    targetColor: validTargetColor,
                  },
                })
              }
              className="w-full"
            >
              👑 Ambil Alih
              {validTargetColor
                ? ` ${DISTRICT_META[validTargetColor].label}`
                : ' Set Lengkap'}
            </Button>
          </div>
        );
      }

      default:
        return null;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <motion.div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="jk-action-modal-title"
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 12 }}
        transition={{ duration: 0.18 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-cute bg-white border-2 border-pink-100 shadow-xl p-5 space-y-4 focus:outline-none"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="shrink-0">
              <GameCard card={card} size="compact" />
            </div>
            <div className="min-w-0">
              <h2
                id="jk-action-modal-title"
                className="text-lg font-extrabold text-cute-text leading-tight"
              >
                {card.name}
              </h2>
              <p className="text-xs font-semibold text-cute-muted mt-1 leading-relaxed">
                {actionMeta.description}
              </p>
              <span className="inline-flex items-center mt-1.5 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-black">
                Nilai: {card.value}M
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal kartu"
            className="w-8 h-8 rounded-full bg-pink-50 hover:bg-pink-100 text-cute-text font-extrabold text-sm flex items-center justify-center shrink-0 transition-colors"
          >
            ✕
          </button>
        </div>

        <hr className="border-pink-100" />

        {/* Play Mode Sections */}
        {renderPropertySection()}
        {renderActionSection()}

        {card.type === 'tolak' && (
          <div className="rounded-xl bg-sky-50 border border-sky-200 px-3.5 py-2.5 text-xs font-semibold text-sky-900">
            🛡️ <strong>Tolak Mentah!</strong> dipakai otomatis saat kamu merespons serangan
            lawan. Di giliranmu, kamu bisa menyimpannya ke Bank.
          </div>
        )}

        {canBank && (
          <div className={canAction ? 'pt-2 border-t border-pink-100' : ''}>
            <Button
              variant={canAction ? 'secondary' : 'primary'}
              onClick={() =>
                emitAndClose({
                  type: 'jk:playBank',
                  payload: { cardId: card.id },
                })
              }
              className="w-full"
            >
              💰 Simpan ke Bank (+{card.value}M)
            </Button>
          </div>
        )}

        <Button variant="ghost" size="sm" onClick={onClose} className="w-full">
          Batal
        </Button>
      </motion.div>
    </div>
  );
}
