'use client';

import { memo, useMemo } from 'react';
import type { DistrictColor, JuraganCard, JuraganPlayerView, Player } from '@/types';
import GameCard from './GameCard';
import {
  DISTRICT_META,
  calcBankTotal,
  calcDistrictRent,
  countCompleteSets,
  isDistrictComplete,
} from './cardMeta';

export interface PlayerTablePanelProps {
  playerView: JuraganPlayerView;
  playerMeta?: Pick<Player, 'id' | 'nickname' | 'emoji' | 'color' | 'isBot'>;
  isMe?: boolean;
  isActiveTurn?: boolean;
  isWaitingResponder?: boolean;
  canMoveWildcards?: boolean;
  onMoveWildcard?: (card: JuraganCard, currentColor: DistrictColor) => void;
  selectableCardIds?: ReadonlySet<string>;
  selectedCardIds?: ReadonlySet<string>;
  onSelectTableCard?: (
    card: JuraganCard,
    source: 'bank' | 'property',
    color?: DistrictColor,
  ) => void;
  selectableCompleteColors?: ReadonlySet<DistrictColor>;
  onSelectCompleteSet?: (color: DistrictColor) => void;
}

function PlayerTablePanel({
  playerView,
  playerMeta,
  isMe = false,
  isActiveTurn = false,
  isWaitingResponder = false,
  canMoveWildcards = false,
  onMoveWildcard,
  selectableCardIds,
  selectedCardIds,
  onSelectTableCard,
  selectableCompleteColors,
  onSelectCompleteSet,
}: PlayerTablePanelProps) {
  const bankTotal = calcBankTotal(playerView.bank);
  const completeSets = countCompleteSets(playerView.properties);
  const nickname = playerMeta?.nickname ?? playerView.id;
  const emoji = playerMeta?.emoji ?? '🧑';
  const avatarBg = playerMeta?.color ?? '#FF9BB5';

  const ringClass = isWaitingResponder
    ? 'border-amber-400 ring-2 ring-amber-300/70 shadow-md'
    : isActiveTurn
      ? 'border-primary ring-2 ring-primary/45 shadow-md'
      : isMe
        ? 'border-pink-200 shadow-soft'
        : 'border-pink-100 shadow-soft';

  const sortedBank = useMemo(
    () => [...playerView.bank].sort((a, b) => b.value - a.value),
    [playerView.bank],
  );

  return (
    <section
      aria-label={`Meja ${nickname}`}
      className={`rounded-cute bg-white/95 border-2 p-3 sm:p-4 transition-all ${ringClass}`}
    >
      {/* Player header & key counters */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-pink-100">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-8 h-8 rounded-full flex items-center justify-center text-base shrink-0 shadow-sm border border-white"
            style={{ backgroundColor: avatarBg }}
          >
            {emoji}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h3 className="font-extrabold text-sm text-cute-text truncate max-w-[140px] sm:max-w-[180px]">
                {nickname}
              </h3>
              {isMe && (
                <span className="px-1.5 py-0.5 rounded-full bg-pink-100 text-pink-700 text-[10px] font-extrabold">
                  Kamu
                </span>
              )}
              {playerMeta?.isBot && (
                <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-700 text-[10px] font-extrabold">
                  BOT
                </span>
              )}
              {isWaitingResponder ? (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold animate-pulse">
                  ⚡ Menunggu Respon
                </span>
              ) : isActiveTurn ? (
                <span className="px-2 py-0.5 rounded-full bg-primary/20 text-pink-700 text-[10px] font-extrabold">
                  ✨ Giliran Aktif
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {/* Stat pills */}
        <div className="flex items-center gap-1.5 flex-wrap text-xs font-extrabold">
          <span
            title="Total Bank"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"
          >
            💰 {bankTotal}M
          </span>
          <span
            title="Set Distrik Lengkap (Target 3 warna berbeda)"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-full border ${
              completeSets >= 3
                ? 'bg-amber-100 text-amber-900 border-amber-300'
                : 'bg-yellow-50 text-amber-800 border-amber-200'
            }`}
          >
            ⭐ {completeSets}/3
          </span>
          <span
            title="Jumlah Kartu di Tangan"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200"
          >
            🃏 {playerView.handCount}
          </span>
        </div>
      </div>

      {/* District property sets */}
      <div className="mt-3">
        {playerView.properties.length === 0 ? (
          <p className="text-xs text-cute-muted font-semibold py-2 text-center bg-cute-bg/60 rounded-xl border border-dashed border-pink-100">
            Belum ada distrik properti
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {playerView.properties.map((set, setIdx) => {
              const meta = DISTRICT_META[set.color];
              const complete = isDistrictComplete(set);
              const rent = calcDistrictRent(set);
              const canPickSet = Boolean(
                complete &&
                  selectableCompleteColors?.has(set.color) &&
                  onSelectCompleteSet,
              );

              return (
                <div
                  key={set.cards[0]?.id ?? `${set.color}-${setIdx}`}
                  className={`min-w-[148px] rounded-xl border-2 overflow-hidden bg-white transition-all ${
                    canPickSet
                      ? 'border-red-400 ring-2 ring-red-200'
                      : complete
                        ? 'border-amber-300 shadow-sm'
                        : meta.borderClass
                  }`}
                >
                  {/* District set header */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2.5 py-1.5 text-white"
                    style={{ backgroundColor: meta.hex }}
                  >
                    <div className="flex items-center gap-1">
                      <span aria-hidden="true" className="text-xs shrink-0">
                        {meta.emoji}
                      </span>
                      <span className="text-xs font-extrabold whitespace-nowrap drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]">
                        {meta.shortLabel}
                      </span>
                      <span className="text-[10px] font-bold opacity-95 shrink-0">
                        ({set.cards.length}/{meta.required})
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span className="px-1.5 py-0.5 rounded-full bg-black/25 text-[10px] font-extrabold whitespace-nowrap">
                        Sewa {rent}M
                      </span>
                      {complete && (
                        <span className="px-1.5 py-0.5 rounded-full bg-amber-300 text-amber-950 text-[9px] font-black tracking-wide whitespace-nowrap">
                          LENGKAP ★
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Cards inside this set */}
                  <div
                    className="p-2 flex flex-wrap items-start gap-1.5"
                    style={{ backgroundColor: `${meta.lightHex}70` }}
                  >
                    {set.cards.map((card) => {
                      const isCardSelectable = Boolean(
                        selectableCardIds?.has(card.id) && onSelectTableCard,
                      );
                      const isCardSelected = Boolean(selectedCardIds?.has(card.id));
                      const showMoveWildcard = Boolean(
                        isMe &&
                          canMoveWildcards &&
                          card.type === 'wildcard' &&
                          onMoveWildcard,
                      );

                      return (
                        <div key={card.id} className="flex flex-col items-center gap-1">
                          <GameCard
                            card={card}
                            size="compact"
                            highlightColor={set.color}
                            selected={isCardSelected}
                            onClick={
                              isCardSelectable
                                ? () => onSelectTableCard?.(card, 'property', set.color)
                                : undefined
                            }
                          />
                          {showMoveWildcard && (
                            <button
                              type="button"
                              onClick={() => onMoveWildcard?.(card, set.color)}
                              aria-label={`Pindahkan wildcard ${card.name} dari ${meta.label}`}
                              className="px-2 py-0.5 rounded-full bg-purple-100 hover:bg-purple-200 text-purple-800 border border-purple-300 text-[10px] font-extrabold transition-colors"
                            >
                              🔄 Pindah
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {canPickSet && (
                    <div className="px-2 py-1.5 bg-red-50 border-t border-red-200">
                      <button
                        type="button"
                        onClick={() => onSelectCompleteSet?.(set.color)}
                        className="w-full py-1 rounded-lg bg-red-500 hover:bg-red-600 text-white text-[11px] font-extrabold transition-colors"
                      >
                        👑 Ambil Alih Set {meta.shortLabel}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bank strip */}
      <div className="mt-2.5 pt-2 border-t border-pink-100/80 flex items-center gap-1.5 flex-wrap">
        <span className="text-[11px] font-extrabold text-cute-muted mr-1">
          Bank ({sortedBank.length}):
        </span>
        {sortedBank.length === 0 ? (
          <span className="text-[11px] text-cute-muted/80 font-semibold">Kosong</span>
        ) : (
          sortedBank.map((card) => {
            const isBankSelectable = Boolean(
              selectableCardIds?.has(card.id) && onSelectTableCard,
            );
            const isBankSelected = Boolean(selectedCardIds?.has(card.id));

            if (isBankSelectable) {
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onSelectTableCard?.(card, 'bank')}
                  aria-label={`Pilih kartu Bank ${card.name} senilai ${card.value}M`}
                  aria-pressed={isBankSelected}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold border transition-all ${
                    isBankSelected
                      ? 'bg-emerald-500 text-white border-emerald-600 ring-2 ring-emerald-200'
                      : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                  }`}
                >
                  <span>💰 {card.value}M</span>
                  {card.type !== 'money' && (
                    <span className="text-[10px] opacity-80 truncate max-w-[72px]">
                      · {card.name}
                    </span>
                  )}
                </button>
              );
            }

            return (
              <span
                key={card.id}
                title={`${card.name} (${card.value}M)`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-extrabold"
              >
                <span>{card.value}M</span>
                {card.type !== 'money' && (
                  <span className="text-[10px] text-emerald-700/75 truncate max-w-[68px]">
                    · {card.name}
                  </span>
                )}
              </span>
            );
          })
        )}
      </div>
    </section>
  );
}

export default memo(PlayerTablePanel);
