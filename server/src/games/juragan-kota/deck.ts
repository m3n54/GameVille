import type { DistrictColor, JuraganCard } from '../../types';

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

export const DISTRICT_SET_SIZE: Record<DistrictColor, number> = {
  kopi: 2,
  pasar: 3,
  hiburan: 3,
  kuliner: 3,
  pelabuhan: 3,
  wisata: 3,
  teknologi: 3,
  bisnis: 2,
};

export const DISTRICT_RENTS: Record<DistrictColor, readonly number[]> = {
  kopi: [1, 2],
  pasar: [1, 2, 3],
  hiburan: [1, 2, 4],
  kuliner: [1, 3, 5],
  pelabuhan: [2, 3, 6],
  wisata: [2, 4, 6],
  teknologi: [2, 4, 7],
  bisnis: [3, 8],
};

interface PropertyDef {
  color: DistrictColor;
  value: number;
  names: readonly string[];
}

const PROPERTY_DEFS: readonly PropertyDef[] = [
  { color: 'kopi', value: 1, names: ['Kedai Kopi', 'Warung Pojok'] },
  { color: 'pasar', value: 1, names: ['Pasar Pagi', 'Sentra Jajanan', 'Kantin Kota'] },
  { color: 'hiburan', value: 2, names: ['Bioskop Mini', 'Studio Musik', 'Galeri Seni'] },
  { color: 'kuliner', value: 2, names: ['Resto Nusantara', 'Food Court', 'Kafe Rooftop'] },
  { color: 'pelabuhan', value: 3, names: ['Stasiun Kota', 'Dermaga Barat', 'Terminal Ekspres'] },
  { color: 'wisata', value: 3, names: ['Pantai Senja', 'Taman Kota', 'Villa Bukit'] },
  { color: 'teknologi', value: 4, names: ['Startup Hub', 'Data Center', 'Menara Riset'] },
  { color: 'bisnis', value: 4, names: ['Menara Sudirman', 'Alun-Alun Utama'] },
];

const DUAL_WILDCARDS: readonly { colors: [DistrictColor, DistrictColor]; value: number; name: string }[] = [
  { colors: ['kopi', 'pasar'], value: 1, name: 'Distrik Ganda: Kopi/Pasar' },
  { colors: ['hiburan', 'kuliner'], value: 2, name: 'Distrik Ganda: Hiburan/Kuliner' },
  { colors: ['pelabuhan', 'wisata'], value: 3, name: 'Distrik Ganda: Transport/Wisata' },
  { colors: ['teknologi', 'bisnis'], value: 4, name: 'Distrik Ganda: Tech/Bisnis' },
  { colors: ['pasar', 'hiburan'], value: 2, name: 'Distrik Ganda: Pasar/Hiburan' },
  { colors: ['kuliner', 'pelabuhan'], value: 3, name: 'Distrik Ganda: Kuliner/Transport' },
];

const DUAL_RENTS: readonly { colors: [DistrictColor, DistrictColor]; name: string }[] = [
  { colors: ['kopi', 'pasar'], name: 'Sewa Kopi/Pasar' },
  { colors: ['hiburan', 'kuliner'], name: 'Sewa Hiburan/Kuliner' },
  { colors: ['pelabuhan', 'wisata'], name: 'Sewa Transport/Wisata' },
  { colors: ['teknologi', 'bisnis'], name: 'Sewa Tech/Bisnis' },
];

export function createJuraganDeck(): JuraganCard[] {
  const cards: JuraganCard[] = [];

  // 1. Money (18 cards): 1M x6, 2M x5, 3M x3, 4M x2, 5M x1, 10M x1
  const moneyCounts: readonly [number, number][] = [
    [1, 6],
    [2, 5],
    [3, 3],
    [4, 2],
    [5, 1],
    [10, 1],
  ];
  for (const [value, count] of moneyCounts) {
    for (let i = 1; i <= count; i++) {
      cards.push({
        id: `jk-money-${value}m-${i}`,
        type: 'money',
        name: `${value}M`,
        value,
      });
    }
  }

  // 2. Single-district properties (22 cards)
  for (const def of PROPERTY_DEFS) {
    def.names.forEach((name, idx) => {
      cards.push({
        id: `jk-prop-${def.color}-${idx + 1}`,
        type: 'property',
        name,
        value: def.value,
        colors: [def.color],
      });
    });
  }

  // 3. Wildcard properties (8 cards: 6 dual + 2 rainbow)
  DUAL_WILDCARDS.forEach((wc, idx) => {
    cards.push({
      id: `jk-wild-dual-${idx + 1}`,
      type: 'wildcard',
      name: wc.name,
      value: wc.value,
      colors: [...wc.colors],
    });
  });
  for (let i = 1; i <= 2; i++) {
    cards.push({
      id: `jk-wild-rainbow-${i}`,
      type: 'wildcard',
      name: 'Distrik Pelangi',
      value: 0,
      colors: [...ALL_DISTRICTS],
    });
  }

  // 4. Rent cards (10 cards: 8 rentDual + 2 rentWild)
  DUAL_RENTS.forEach((rent, idx) => {
    for (let copy = 1; copy <= 2; copy++) {
      cards.push({
        id: `jk-rent-dual-${idx + 1}-${copy}`,
        type: 'rentDual',
        name: rent.name,
        value: 1,
        colors: [...rent.colors],
      });
    }
  });
  for (let i = 1; i <= 2; i++) {
    cards.push({
      id: `jk-rent-wild-${i}`,
      type: 'rentWild',
      name: 'Sewa Semua Distrik',
      value: 3,
      colors: [...ALL_DISTRICTS],
    });
  }

  // 5. Action cards (22 cards)
  const actions: readonly { type: JuraganCard['type']; name: string; value: number; count: number }[] = [
    { type: 'draw2', name: 'Ambil 2 Kartu', value: 1, count: 5 },
    { type: 'doubleRent', name: 'Sewa Ganda', value: 1, count: 2 },
    { type: 'traktir', name: 'Traktir Semua', value: 2, count: 3 },
    { type: 'tagih', name: 'Tagih Utang', value: 3, count: 3 },
    { type: 'sita', name: 'Sita Aset', value: 3, count: 3 },
    { type: 'tukar', name: 'Tukar Paksa', value: 3, count: 2 },
    { type: 'ambilAlih', name: 'Ambil Alih', value: 5, count: 1 },
    { type: 'tolak', name: 'Tolak Mentah!', value: 4, count: 3 },
  ];
  for (const act of actions) {
    for (let i = 1; i <= act.count; i++) {
      cards.push({
        id: `jk-act-${act.type}-${i}`,
        type: act.type,
        name: act.name,
        value: act.value,
      });
    }
  }

  return cards;
}

export function shuffleCards<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export function drawCards(
  pile: { deck: JuraganCard[]; discardPile: JuraganCard[] },
  count: number,
  rng: () => number = Math.random,
): JuraganCard[] {
  const drawn: JuraganCard[] = [];
  for (let i = 0; i < count; i++) {
    if (pile.deck.length === 0) {
      if (pile.discardPile.length === 0) break;
      pile.deck = shuffleCards(pile.discardPile, rng);
      pile.discardPile = [];
    }
    const card = pile.deck.pop();
    if (!card) break;
    drawn.push(card);
  }
  return drawn;
}
