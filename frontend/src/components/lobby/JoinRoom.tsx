'use client';

import { useEffect, useId, useState } from 'react';
import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';

interface JoinRoomProps {
  onJoin: (pin: string, nickname: string, color: string, emoji: string) => void;
  /** Server/validation error surfaced from useRoom — rendered inline. */
  error?: string | null;
  /** Disables submit while a join ack is in flight. */
  submitting?: boolean;
  /** Pre-fill the PIN field (used when arriving from /room/[pin] without membership). */
  initialPin?: string;
  /** Monotonic selection counter so re-clicking the same public room refills the PIN. */
  pinSelectionSeq?: number;
}

const COLORS = [
  { hex: '#FF9BB5', label: 'Merah Muda' },
  { hex: '#A8D8EA', label: 'Biru Langit' },
  { hex: '#B5EAD7', label: 'Hijau Mint' },
  { hex: '#FFD3B6', label: 'Persik' },
  { hex: '#C3AED6', label: 'Ungu Lavender' },
  { hex: '#FFB347', label: 'Oranye' },
] as const;

const EMOJIS = [
  { icon: '🦊', label: 'Rubah' },
  { icon: '🐰', label: 'Kelinci' },
  { icon: '🐼', label: 'Panda' },
  { icon: '🐱', label: 'Kucing' },
  { icon: '🦁', label: 'Singa' },
  { icon: '🐸', label: 'Katak' },
  { icon: '🐵', label: 'Monyet' },
  { icon: '🐶', label: 'Anjing' },
] as const;

export default function JoinRoom({
  onJoin,
  error,
  submitting = false,
  initialPin,
  pinSelectionSeq,
}: JoinRoomProps) {
  const pinId = useId();
  const nicknameId = useId();
  const [pin, setPin] = useState(initialPin ?? '');
  const [nickname, setNickname] = useState('');
  const [color, setColor] = useState<string>(COLORS[0].hex);
  const [emoji, setEmoji] = useState<string>(EMOJIS[0].icon);

  useEffect(() => {
    if (initialPin) setPin(initialPin);
  }, [initialPin, pinSelectionSeq]);

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={pinId} className="block text-sm font-semibold text-cute-text mb-1">
          Kode ruang
        </label>
        <Input
          id={pinId}
          value={pin}
          onChange={(v) => setPin(v.replace(/\D/g, '').slice(0, 6))}
          placeholder="Kode ruang (6 angka)..."
          maxLength={6}
        />
      </div>
      <div>
        <label htmlFor={nicknameId} className="block text-sm font-semibold text-cute-text mb-1">
          Nama panggilan
        </label>
        <Input
          id={nicknameId}
          value={nickname}
          onChange={setNickname}
          placeholder="Nama panggilan..."
          maxLength={12}
        />
      </div>
      <div>
        <p className="text-sm font-semibold text-cute-text mb-2">Warna</p>
        <div className="flex gap-2 flex-wrap">
          {COLORS.map(({ hex, label }) => (
            <button
              key={hex}
              type="button"
              onClick={() => setColor(hex)}
              aria-label={`Pilih warna ${label}`}
              aria-pressed={color === hex}
              className={`w-11 h-11 rounded-full transition-transform ${color === hex ? 'scale-110 ring-2 ring-offset-2 ring-pink-400' : ''}`}
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      </div>
      <div>
        <p className="text-sm font-semibold text-cute-text mb-2">Avatar</p>
        <div className="flex gap-2 flex-wrap">
          {EMOJIS.map(({ icon, label }) => (
            <button
              key={icon}
              type="button"
              onClick={() => setEmoji(icon)}
              aria-label={`Pilih avatar ${label}`}
              aria-pressed={emoji === icon}
              className={`text-2xl w-11 h-11 flex items-center justify-center rounded-full transition-transform ${
                emoji === icon ? 'scale-110 bg-pink-100 ring-2 ring-pink-400' : ''
              }`}
            >
              {icon}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-500 bg-red-50 rounded-lg px-3 py-2">
          ⚠️ {error}
        </p>
      )}
      <Button
        onClick={() => {
          const nick = nickname.trim() || 'Player';
          onJoin(pin, nick, color, emoji);
        }}
        disabled={pin.length !== 6 || !nickname.trim() || submitting}
        className="w-full"
      >
        {submitting ? '⏳ Bergabung...' : '🔗 Gabung Ruang'}
      </Button>
    </div>
  );
}
