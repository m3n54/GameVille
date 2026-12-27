'use client';

import type { CSSProperties } from 'react';
import { motion } from 'framer-motion';
import type { DistrictColor, JuraganCard } from '@/types';
import { CARD_ACTION_META, DISTRICT_META, RAINBOW_GRADIENT } from './cardMeta';

export interface GameCardProps {
  card: JuraganCard;
  size?: 'compact' | 'normal';
  selected?: boolean;
  disabled?: boolean;
  highlightColor?: DistrictColor;
  badgeText?: string;
  onClick?: () => void;
  className?: string;
}

function getHeaderBackground(card: JuraganCard, highlightColor?: DistrictColor): CSSProperties {
  if (card.type === 'property') {
    const color = highlightColor ?? card.colors?.[0];
    if (color) {
      return { backgroundColor: DISTRICT_META[color].hex };
    }
  }

  if (card.type === 'wildcard' || card.type === 'rentDual' || card.type === 'rentWild') {
    const colors = card.colors ?? [];
    if (card.type === 'rentWild' || colors.length > 2) {
      return { backgroundImage: RAINBOW_GRADIENT };
    }
    if (colors.length === 2) {
      const c1 = DISTRICT_META[colors[0]!].hex;
      const c2 = DISTRICT_META[colors[1]!].hex;
      return {
        backgroundImage: `linear-gradient(115deg, ${c1} 0%, ${c1} 49%, ${c2} 51%, ${c2} 100%)`,
      };
    }
    if (colors.length === 1) {
      return { backgroundColor: DISTRICT_META[colors[0]!].hex };
    }
  }

  return { backgroundColor: CARD_ACTION_META[card.type].accentHex };
}

function getCardEmoji(card: JuraganCard, highlightColor?: DistrictColor): string {
  if (card.type === 'property') {
    const color = highlightColor ?? card.colors?.[0];
    return color ? DISTRICT_META[color].emoji : CARD_ACTION_META.property.emoji;
  }
  if (card.type === 'wildcard') {
    const colors = card.colors ?? [];
    if (colors.length === 2) {
      return `${DISTRICT_META[colors[0]!].emoji}${DISTRICT_META[colors[1]!].emoji}`;
    }
    return CARD_ACTION_META.wildcard.emoji;
  }
  return CARD_ACTION_META[card.type].emoji;
}

function getHeaderLabel(card: JuraganCard, highlightColor?: DistrictColor): string {
  if (card.type === 'property') {
    const color = highlightColor ?? card.colors?.[0];
    return color ? DISTRICT_META[color].shortLabel : 'Properti';
  }
  if (card.type === 'wildcard') {
    const colors = card.colors ?? [];
    if (colors.length > 2) return 'Pelangi';
    if (colors.length === 2) {
      return `${DISTRICT_META[colors[0]!].shortLabel}/${DISTRICT_META[colors[1]!].shortLabel}`;
    }
    return 'Wildcard';
  }
  if (card.type === 'rentDual') {
    const colors = card.colors ?? [];
    if (colors.length === 2) {
      return `${DISTRICT_META[colors[0]!].shortLabel}/${DISTRICT_META[colors[1]!].shortLabel}`;
    }
    return 'Sewa';
  }
  return CARD_ACTION_META[card.type].shortLabel;
}

function buildAriaLabel(card: JuraganCard, selected: boolean, highlightColor?: DistrictColor): string {
  const parts = [card.name, `nilai ${card.value}M`];
  if (card.type === 'property') {
    const color = highlightColor ?? card.colors?.[0];
    if (color) parts.push(DISTRICT_META[color].label);
  } else if (card.type === 'wildcard') {
    parts.push((card.colors?.length ?? 0) > 2 ? 'wildcard semua distrik' : 'wildcard ganda');
  } else {
    parts.push(CARD_ACTION_META[card.type].shortLabel);
  }
  if (selected) parts.push('dipilih');
  return parts.join(', ');
}

export default function GameCard({
  card,
  size = 'normal',
  selected = false,
  disabled = false,
  highlightColor,
  badgeText,
  onClick,
  className = '',
}: GameCardProps) {
  const isCompact = size === 'compact';
  const isInteractive = Boolean(onClick) && !disabled;
  const actionMeta = CARD_ACTION_META[card.type];
  const headerStyle = getHeaderBackground(card, highlightColor);
  const emoji = getCardEmoji(card, highlightColor);
  const headerLabel = getHeaderLabel(card, highlightColor);
  const ariaLabel = buildAriaLabel(card, selected, highlightColor);

  const primaryPropColor =
    card.type === 'property' ? (highlightColor ?? card.colors?.[0]) : undefined;
  const propMeta = primaryPropColor ? DISTRICT_META[primaryPropColor] : undefined;

  const surfaceBg =
    card.type === 'money'
      ? '#F0FDF4'
      : card.type === 'property' && propMeta
        ? '#FFFFFF'
        : card.type === 'wildcard'
          ? '#FAF7FF'
          : actionMeta.tintBg;

  const frameClasses = [
    'relative flex flex-col overflow-hidden text-left select-none transition-shadow border-2 bg-white shadow-soft',
    isCompact
      ? 'w-[92px] sm:w-[100px] min-h-[96px] rounded-xl'
      : 'w-[120px] sm:w-[132px] min-h-[164px] rounded-cute',
    selected
      ? 'border-primary ring-4 ring-primary/40 shadow-md'
      : 'border-pink-100/90 hover:border-primary/60',
    disabled ? 'opacity-55 cursor-not-allowed' : onClick ? 'cursor-pointer' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const cardBody = (
    <>
      {/* Top color band */}
      <div
        className={`relative flex items-center justify-between gap-1 px-2 text-white ${
          isCompact ? 'h-6' : 'h-8'
        }`}
        style={headerStyle}
      >
        <span
          className={`font-extrabold tracking-tight truncate drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)] ${
            isCompact ? 'text-[10px]' : 'text-[11px]'
          }`}
        >
          {headerLabel}
        </span>
        <span
          className={`shrink-0 inline-flex items-center justify-center rounded-full font-black leading-none shadow-sm border ${
            card.value > 0
              ? 'bg-amber-50 text-amber-900 border-amber-300'
              : 'bg-white/90 text-slate-500 border-slate-200'
          } ${isCompact ? 'px-1.5 py-0.5 text-[10px]' : 'px-1.5 py-0.5 text-[11px]'}`}
        >
          {card.value}M
        </span>
      </div>

      {/* Main body */}
      <div
        className={`flex-1 flex flex-col items-center justify-between text-center ${
          isCompact ? 'px-1.5 py-1.5 gap-1' : 'px-2.5 py-2.5 gap-1.5'
        }`}
        style={{ backgroundColor: surfaceBg }}
      >
        {card.type === 'money' ? (
          <div className="flex-1 flex flex-col items-center justify-center">
            <span aria-hidden="true" className={isCompact ? 'text-lg leading-none' : 'text-2xl leading-none'}>
              {emoji}
            </span>
            <span
              className={`font-black text-emerald-700 leading-tight mt-0.5 ${
                isCompact ? 'text-base' : 'text-2xl'
              }`}
            >
              {card.value}M
            </span>
            {!isCompact && (
              <span className="text-[10px] font-bold text-emerald-600/90 mt-0.5">
                Simpan ke Bank
              </span>
            )}
          </div>
        ) : (
          <>
            <span
              aria-hidden="true"
              className={
                isCompact
                  ? 'text-lg leading-none mt-0.5'
                  : 'text-2xl leading-none mt-0.5'
              }
            >
              {emoji}
            </span>

            <p
              className={`font-extrabold text-cute-text leading-tight line-clamp-2 ${
                isCompact ? 'text-[11px]' : 'text-xs'
              }`}
            >
              {card.name}
            </p>

            {/* Footer hint on normal cards */}
            {!isCompact && propMeta && (
              <div className="w-full rounded-lg bg-pink-50/70 border border-pink-100 px-1.5 py-1 text-[10px] font-bold text-cute-text/80">
                Sewa: {propMeta.rents.map((r) => `${r}M`).join(' / ')}
              </div>
            )}

            {!isCompact && card.type === 'wildcard' && card.colors && (
              <div className="flex items-center justify-center gap-1 flex-wrap">
                {card.colors.length > 2 ? (
                  <span className="text-[10px] font-bold text-purple-700 bg-purple-100/80 px-1.5 py-0.5 rounded-full">
                    Semua Distrik
                  </span>
                ) : (
                  card.colors.map((c) => (
                    <span
                      key={c}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold border"
                      style={{
                        backgroundColor: DISTRICT_META[c].lightHex,
                        color: DISTRICT_META[c].textHex,
                        borderColor: `${DISTRICT_META[c].hex}55`,
                      }}
                    >
                      {DISTRICT_META[c].shortLabel}
                    </span>
                  ))
                )}
              </div>
            )}

            {!isCompact &&
              card.type !== 'property' &&
              card.type !== 'wildcard' && (
                <p className="text-[10px] leading-snug font-semibold text-cute-text/75 line-clamp-2">
                  {actionMeta.description}
                </p>
              )}
          </>
        )}

        {badgeText && (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-primary/15 text-pink-700 text-[9px] font-extrabold">
            {badgeText}
          </span>
        )}
      </div>
    </>
  );

  if (onClick) {
    return (
      <motion.button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-pressed={selected}
        whileHover={isInteractive ? { y: -4, scale: 1.02 } : undefined}
        whileTap={isInteractive ? { scale: 0.98 } : undefined}
        transition={{ type: 'spring', stiffness: 420, damping: 28 }}
        className={frameClasses}
      >
        {cardBody}
      </motion.button>
    );
  }

  return (
    <motion.div
      role="img"
      aria-label={ariaLabel}
      className={frameClasses}
    >
      {cardBody}
    </motion.div>
  );
}
