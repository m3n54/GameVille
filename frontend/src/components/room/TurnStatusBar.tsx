'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { useTurnStatus, type UseTurnStatusOptions } from '@/hooks/useTurnStatus';
import { formatPlayerLabel, getCountdownDisplay } from '@/lib/turnUtils';

export type TurnStatusBarProps = UseTurnStatusOptions;

export default function TurnStatusBar(props: TurnStatusBarProps) {
  const {
    turnPlayerId,
    activePlayer,
    isMyTurn,
    pausedForDisconnect,
    remainingMs,
    durationMs,
    timeoutToast,
  } = useTurnStatus(props);

  if ((!turnPlayerId && !timeoutToast) || (props.isGameOver && !timeoutToast)) {
    return null;
  }

  const showTurnRow = Boolean(turnPlayerId) && !props.isGameOver;
  const playerLabel = formatPlayerLabel(activePlayer);
  const countdown = remainingMs !== null ? getCountdownDisplay(remainingMs) : null;
  const safeDuration = durationMs > 0 ? durationMs : 90_000;
  const progressPct =
    remainingMs !== null
      ? Math.max(0, Math.min(100, (remainingMs / safeDuration) * 100))
      : 0;

  const barColorClass =
    countdown?.urgency === 'critical'
      ? 'bg-red-400 animate-pulse'
      : countdown?.urgency === 'warning'
        ? 'bg-amber-400'
        : 'bg-primary';

  const countdownPillClass = pausedForDisconnect
    ? 'bg-amber-50 text-amber-700 border-amber-200'
    : countdown?.urgency === 'critical'
      ? 'bg-red-100 text-red-600 border-red-200'
      : countdown?.urgency === 'warning'
        ? 'bg-amber-100 text-amber-700 border-amber-200'
        : 'bg-pink-50 text-cute-text border-pink-100';

  const turnPillClass = pausedForDisconnect
    ? 'bg-amber-50 text-amber-700 border-amber-200 animate-pulse'
    : isMyTurn
      ? 'bg-pink-100 text-pink-700 border-primary/40'
      : 'bg-blue-50 text-cute-text border-secondary/40';

  const turnPillText = pausedForDisconnect
    ? `⏳ Menunggu ${playerLabel} menyambung ulang...`
    : isMyTurn
      ? '🎯 Giliranmu!'
      : `Giliran ${playerLabel}`;

  return (
    <div className="bg-cute-surface rounded-cute shadow-soft p-3 mb-3 space-y-2">
      {showTurnRow && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center px-3 py-1 rounded-full border text-xs sm:text-sm font-bold ${turnPillClass}`}
            >
              {turnPillText}
            </span>

            {countdown !== null && (
              <span
                className={`inline-flex items-center px-3 py-1 rounded-full border text-xs font-bold tabular-nums ${countdownPillClass}`}
                aria-label={`Sisa waktu ${countdown.seconds} detik`}
              >
                ⏱️ {countdown.seconds}d
              </span>
            )}
          </div>

          {countdown !== null && (
            <div className="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden">
              <motion.div
                className={`h-full rounded-full origin-left ${barColorClass}`}
                style={{ width: '100%' }}
                initial={false}
                animate={{ scaleX: progressPct / 100 }}
                transition={{ duration: 0.25, ease: 'linear' }}
              />
            </div>
          )}
        </>
      )}

      <AnimatePresence>
        {timeoutToast && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            role="status"
            className="bg-warning text-cute-text rounded-xl px-3 py-1.5 text-xs sm:text-sm font-bold"
          >
            {timeoutToast}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
