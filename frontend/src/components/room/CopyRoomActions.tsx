'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '@/lib/clipboard';

const COPIED_RESET_MS = 2_000;

export default function CopyRoomActions({ pin }: { pin: string }) {
  const [pinCopied, setPinCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const pinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pinTimerRef.current !== null) {
        clearTimeout(pinTimerRef.current);
        pinTimerRef.current = null;
      }
      if (linkTimerRef.current !== null) {
        clearTimeout(linkTimerRef.current);
        linkTimerRef.current = null;
      }
    };
  }, []);

  const handleCopyPin = useCallback(async () => {
    const ok = await copyTextToClipboard(pin);
    if (!ok || !mountedRef.current) return;

    setPinCopied(true);
    if (pinTimerRef.current !== null) {
      clearTimeout(pinTimerRef.current);
    }
    pinTimerRef.current = setTimeout(() => {
      setPinCopied(false);
      pinTimerRef.current = null;
    }, COPIED_RESET_MS);
  }, [pin]);

  const handleCopyLink = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const ok = await copyTextToClipboard(window.location.href);
    if (!ok || !mountedRef.current) return;

    setLinkCopied(true);
    if (linkTimerRef.current !== null) {
      clearTimeout(linkTimerRef.current);
    }
    linkTimerRef.current = setTimeout(() => {
      setLinkCopied(false);
      linkTimerRef.current = null;
    }, COPIED_RESET_MS);
  }, []);

  return (
    <div className="flex flex-wrap items-center gap-2 mt-1">
      <span className="text-cute-muted text-sm">Kode ruang:</span>
      <button
        type="button"
        onClick={handleCopyPin}
        title="Salin kode ruang"
        aria-label={`Salin kode ruang ${pin}`}
        className={`inline-flex items-center px-3 py-0.5 rounded-full border text-sm font-bold transition-colors cursor-pointer ${
          pinCopied
            ? 'bg-success/40 text-green-700 border-success'
            : 'bg-pink-50 hover:bg-pink-100 text-primary border-primary/30 font-mono text-base'
        }`}
      >
        {pinCopied ? '✅ Tersalin!' : pin}
      </button>

      <button
        type="button"
        onClick={handleCopyLink}
        title="Salin link ruang"
        aria-label="Salin link ruang"
        className={`inline-flex items-center px-3 py-1 rounded-full border text-xs font-bold transition-colors cursor-pointer ${
          linkCopied
            ? 'bg-success/40 text-green-700 border-success'
            : 'bg-secondary/25 hover:bg-secondary/40 text-cute-text border-secondary/50'
        }`}
      >
        {linkCopied ? '✅ Link Tersalin!' : '📋 Salin Link'}
      </button>
    </div>
  );
}
