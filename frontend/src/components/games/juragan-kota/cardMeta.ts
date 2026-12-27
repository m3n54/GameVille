import type {
  DistrictColor,
  DistrictSet,
  JuraganCard,
  JuraganCardType,
  JuraganKotaView,
} from '@/types';

export const ALL_DISTRICTS: readonly DistrictColor[] = [
  'kopi',
  'pasar',
  'hiburan',
  'kuliner',
  'pelabuhan',
  'wisata',
  'teknologi',
  'bisnis',
] as const;

export const RAINBOW_GRADIENT =
  'linear-gradient(90deg, #8D5B4C 0%, #38BDF8 15%, #EC4899 30%, #F97316 45%, #EF4444 60%, #EAB308 75%, #10B981 88%, #2563EB 100%)';

export interface DistrictMeta {
  color: DistrictColor;
  label: string;
  shortLabel: string;
  emoji: string;
  required: number;
  rents: readonly number[];
  hex: string;
  lightHex: string;
  textHex: string;
  badgeClass: string;
  borderClass: string;
}

export const DISTRICT_META: Record<DistrictColor, DistrictMeta> = {
  kopi: {
    color: 'kopi',
    label: 'Distrik Kopi',
    shortLabel: 'Kopi',
    emoji: '☕',
    required: 2,
    rents: [1, 2],
    hex: '#8D5B4C',
    lightHex: '#F5EBE6',
    textHex: '#5C3A2E',
    badgeClass: 'bg-[#F5EBE6] text-[#5C3A2E] border-[#8D5B4C]/40',
    borderClass: 'border-[#8D5B4C]/40',
  },
  pasar: {
    color: 'pasar',
    label: 'Distrik Pasar',
    shortLabel: 'Pasar',
    emoji: '🧺',
    required: 3,
    rents: [1, 2, 3],
    hex: '#0EA5E9',
    lightHex: '#E0F2FE',
    textHex: '#0369A1',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-300',
    borderClass: 'border-sky-300',
  },
  hiburan: {
    color: 'hiburan',
    label: 'Distrik Hiburan',
    shortLabel: 'Hiburan',
    emoji: '🎬',
    required: 3,
    rents: [1, 2, 4],
    hex: '#EC4899',
    lightHex: '#FCE7F3',
    textHex: '#9D174D',
    badgeClass: 'bg-pink-100 text-pink-800 border-pink-300',
    borderClass: 'border-pink-300',
  },
  kuliner: {
    color: 'kuliner',
    label: 'Distrik Kuliner',
    shortLabel: 'Kuliner',
    emoji: '🍜',
    required: 3,
    rents: [1, 3, 5],
    hex: '#F97316',
    lightHex: '#FFEDD5',
    textHex: '#9A3412',
    badgeClass: 'bg-orange-100 text-orange-800 border-orange-300',
    borderClass: 'border-orange-300',
  },
  pelabuhan: {
    color: 'pelabuhan',
    label: 'Distrik Transport',
    shortLabel: 'Transport',
    emoji: '⚓',
    required: 3,
    rents: [2, 3, 6],
    hex: '#EF4444',
    lightHex: '#FEE2E2',
    textHex: '#991B1B',
    badgeClass: 'bg-red-100 text-red-800 border-red-300',
    borderClass: 'border-red-300',
  },
  wisata: {
    color: 'wisata',
    label: 'Distrik Wisata',
    shortLabel: 'Wisata',
    emoji: '🏖️',
    required: 3,
    rents: [2, 4, 6],
    hex: '#B45309',
    lightHex: '#FEF9C3',
    textHex: '#854D0E',
    badgeClass: 'bg-yellow-100 text-yellow-900 border-yellow-300',
    borderClass: 'border-yellow-300',
  },
  teknologi: {
    color: 'teknologi',
    label: 'Distrik Teknologi',
    shortLabel: 'Teknologi',
    emoji: '💻',
    required: 3,
    rents: [2, 4, 7],
    hex: '#10B981',
    lightHex: '#D1FAE5',
    textHex: '#065F46',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    borderClass: 'border-emerald-300',
  },
  bisnis: {
    color: 'bisnis',
    label: 'Distrik Bisnis',
    shortLabel: 'Bisnis',
    emoji: '🏢',
    required: 2,
    rents: [3, 8],
    hex: '#2563EB',
    lightHex: '#DBEAFE',
    textHex: '#1E40AF',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
    borderClass: 'border-blue-300',
  },
};

export interface CardActionMeta {
  emoji: string;
  shortLabel: string;
  description: string;
  accentHex: string;
  tintBg: string;
}

export const CARD_ACTION_META: Record<JuraganCardType, CardActionMeta> = {
  money: {
    emoji: '💰',
    shortLabel: 'Uang',
    description: 'Simpan ke Bank untuk bayar sewa & tagihan',
    accentHex: '#22C55E',
    tintBg: '#ECFDF5',
  },
  property: {
    emoji: '🏘️',
    shortLabel: 'Properti',
    description: 'Pasang untuk melengkapi set distrik',
    accentHex: '#FF9BB5',
    tintBg: '#FFF5F7',
  },
  wildcard: {
    emoji: '🌈',
    shortLabel: 'Wildcard',
    description: 'Bisa dipasang & dipindah antar distrik yang cocok',
    accentHex: '#8B5CF6',
    tintBg: '#F5F3FF',
  },
  rentDual: {
    emoji: '🏠',
    shortLabel: 'Sewa Ganda',
    description: 'Tagih sewa ke semua lawan dari salah satu distrik ini',
    accentHex: '#14B8A6',
    tintBg: '#F0FDFA',
  },
  rentWild: {
    emoji: '🌆',
    shortLabel: 'Sewa Bebas',
    description: 'Tagih sewa distrik mana pun ke 1 lawan pilihan',
    accentHex: '#6366F1',
    tintBg: '#EEF2FF',
  },
  draw2: {
    emoji: '🃏',
    shortLabel: '+2 Kartu',
    description: 'Ambil 2 kartu tambahan dari dek',
    accentHex: '#38BDF8',
    tintBg: '#F0F9FF',
  },
  doubleRent: {
    emoji: '✖️2',
    shortLabel: 'Sewa 2x',
    description: 'Gandakan tagihan sewa berikutnya di giliran ini',
    accentHex: '#F59E0B',
    tintBg: '#FFFBEB',
  },
  traktir: {
    emoji: '🎉',
    shortLabel: 'Traktir 2M',
    description: 'Semua lawan wajib bayar 2M ke kamu',
    accentHex: '#EC4899',
    tintBg: '#FDF2F8',
  },
  tagih: {
    emoji: '💸',
    shortLabel: 'Tagih 5M',
    description: 'Pilih 1 lawan untuk bayar 5M ke kamu',
    accentHex: '#F97316',
    tintBg: '#FFF7ED',
  },
  sita: {
    emoji: '🤏',
    shortLabel: 'Sita Aset',
    description: 'Ambil 1 kartu properti lawan dari set yang belum lengkap',
    accentHex: '#E11D48',
    tintBg: '#FFF1F2',
  },
  tukar: {
    emoji: '🔄',
    shortLabel: 'Tukar Paksa',
    description: 'Tukar 1 propertimu dengan 1 properti lawan (set belum lengkap)',
    accentHex: '#9333EA',
    tintBg: '#FAF5FF',
  },
  ambilAlih: {
    emoji: '👑',
    shortLabel: 'Ambil Alih',
    description: 'Rebut 1 set distrik lengkap milik lawan!',
    accentHex: '#B91C1C',
    tintBg: '#FEF2F2',
  },
  tolak: {
    emoji: '🛡️',
    shortLabel: 'Tolak!',
    description: 'Batalkan aksi lawan saat kamu jadi target (atau simpan ke Bank)',
    accentHex: '#0284C7',
    tintBg: '#F0F9FF',
  },
};

export interface CardPlayModes {
  canBank: boolean;
  canProperty: boolean;
  canAction: boolean;
}

export function isDistrictComplete(set: DistrictSet): boolean {
  return set.cards.length >= DISTRICT_META[set.color].required;
}

export function calcDistrictRent(set: DistrictSet): number {
  if (set.cards.length === 0) return 0;
  const table = DISTRICT_META[set.color].rents;
  const idx = Math.min(set.cards.length, table.length) - 1;
  return table[idx] ?? 0;
}

export function countCompleteSets(properties: readonly DistrictSet[]): number {
  const completeColors = new Set<DistrictColor>();
  for (const set of properties) {
    if (isDistrictComplete(set)) {
      completeColors.add(set.color);
    }
  }
  return completeColors.size;
}

export function calcBankTotal(bank: readonly JuraganCard[]): number {
  let total = 0;
  for (const card of bank) {
    total += card.value;
  }
  return total;
}

export function getCardPlayModes(card: JuraganCard): CardPlayModes {
  switch (card.type) {
    case 'money':
      return { canBank: card.value > 0, canProperty: false, canAction: false };
    case 'property':
    case 'wildcard':
      return { canBank: false, canProperty: true, canAction: false };
    case 'tolak':
      return { canBank: card.value > 0, canProperty: false, canAction: false };
    default:
      return { canBank: card.value > 0, canProperty: false, canAction: true };
  }
}

export function getWaitingResponderId(view: JuraganKotaView): string | null {
  if (view.winner != null || view.phase !== 'actionPending' || !view.pendingAction) {
    return null;
  }
  const { pendingAction } = view;
  if (pendingAction.tolakChain) {
    return pendingAction.tolakChain.responderId;
  }
  const responded = new Set(pendingAction.respondedPlayerIds);
  return pendingAction.targetPlayerIds.find((id) => !responded.has(id)) ?? null;
}
