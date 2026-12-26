# Fase 3 — Game ke-5: 🏙️ Juragan Kota (Game Kartu Properti Orisinal + Bot AI)

**Tanggal:** 2026-12-26
**Status:** Draft untuk Review
**Cakupan:** Engine game ke-5 orisinal (`'juragan-kota'`) di atas `BaseGame`, deck 80 kartu bertema 8 Distrik Nusantara, state machine `PendingAction` + rantai *Tolak Mentah!*, proyeksi anti-cheat pemain & penonton (`PER_PLAYER_GAMES` + `stateForSpectator`), Bot AI reaktif (`BotRunner` + `juraganKotaBot`), serta UI meja kartu responsif berbasis klik-kartu.

---

## 1. Tujuan & Prinsip Desain

### Tujuan
- Menambah variasi game ke-5 bergenre kartu set-collection & aksi interaktif (**2–4 pemain**) yang 100% orisinal milik GameVille (clean-room, tanpa menyalin kode/merek dagang *Monopoly Deal*).
- Memanfaatkan langsung infrastruktur **Fase 1 (`BotRunner`)** dan **Fase 2 (`PER_PLAYER_GAMES`, `stateForSpectator`, `PublicRooms`)** tanpa duplikasi arsitektur.
- Menjamin **anti-cheat total**: `deck` dan `hand` lawan tidak pernah dikirim ke client; penonton hanya melihat meja publik (`bank`, `properties`, `handCount`, `discardTop`, `lastLog`).

### Di Luar Cakupan (YAGNI)
- Tidak ada kartu upgrade Cabang/Menara pada V1 (80 kartu inti saja agar meja tetap lega di mobile & desktop).
- Tidak ada drag-and-drop kartu (interaksi klik kartu → modal aksi cepat).
- Tidak ada sub-fase `pendingWildcardAssignment` terpisah: wildcard yang diterima dari pembayaran/curi otomatis masuk ke distrik terbaik yang valid bagi penerima dan selalu bisa dipindah warna gratis saat giliran penerima (`jk:moveWildcard`).

---

## 2. Desain Deck 80 Kartu & Aturan Permainan

### 2.1 8 Distrik Nusantara
| `DistrictColor` | Label Indonesia | Ukuran Set | Tabel Sewa (M) | Properti (Nilai M) |
|---|---|---|---|---|
| `kopi` | Warung & Kopi | 2 | `[1, 2]` | Kedai Kopi (1M), Warung Pojok (1M) |
| `pasar` | Pasar & Jajanan | 3 | `[1, 2, 3]` | Pasar Pagi (1M), Sentra Jajanan (1M), Kantin Kota (1M) |
| `hiburan` | Hiburan & Seni | 3 | `[1, 2, 4]` | Bioskop Mini (2M), Studio Musik (2M), Galeri Seni (2M) |
| `kuliner` | Kuliner Kota | 3 | `[1, 3, 5]` | Resto Nusantara (2M), Food Court (2M), Kafe Rooftop (2M) |
| `pelabuhan` | Transportasi | 3 | `[2, 3, 6]` | Stasiun Kota (3M), Dermaga Barat (3M), Terminal Ekspres (3M) |
| `wisata` | Pariwisata | 3 | `[2, 4, 6]` | Pantai Senja (3M), Taman Kota (3M), Villa Bukit (3M) |
| `teknologi` | Teknologi | 3 | `[2, 4, 7]` | Startup Hub (4M), Data Center (4M), Menara Riset (4M) |
| `bisnis` | Pusat Bisnis | 2 | `[3, 8]` | Menara Sudirman (4M), Alun-Alun Utama (4M) |

### 2.2 Komposisi Deck (Tepat 80 Kartu)
1. **Uang (`money`, 18 kartu):** `1M` ×6, `2M` ×5, `3M` ×3, `4M` ×2, `5M` ×1, `10M` ×1.
2. **Properti Tunggal (`property`, 22 kartu):** sesuai tabel §2.1 (`2+3+3+3+3+3+3+2 = 22`).
3. **Properti Wildcard (`wildcard`, 8 kartu):**
   - 6 kartu **Distrik Ganda**: `['kopi','pasar']` (1M), `['hiburan','kuliner']` (2M), `['pelabuhan','wisata']` (3M), `['teknologi','bisnis']` (4M), `['pasar','hiburan']` (2M), `['kuliner','pelabuhan']` (3M).
   - 2 kartu **Distrik Pelangi** (semua 8 warna, nilai `0M`, tidak bisa masuk bank).
4. **Kartu Sewa (`rentDual` & `rentWild`, 10 kartu):**
   - 8 kartu `rentDual` (nilai `1M`, tagih semua lawan): 2× `['kopi','pasar']`, 2× `['hiburan','kuliner']`, 2× `['pelabuhan','wisata']`, 2× `['teknologi','bisnis']`.
   - 2 kartu `rentWild` (nilai `3M`, pilih 1 distrik milikmu & tagih 1 lawan).
5. **Kartu Aksi (22 kartu):**
   - `draw2` (*Ambil 2 Kartu*, `1M`) ×5 — ambil 2 kartu tambahan segera.
   - `doubleRent` (*Sewa Ganda*, `1M`) ×2 — gandakan sewa berikutnya pada giliran ini (`rentMultiplier *= 2`, maks 4×).
   - `traktir` (*Traktir Semua*, `2M`) ×3 — semua lawan membayar `2M`.
   - `tagih` (*Tagih Utang*, `3M`) ×3 — 1 lawan terpilih membayar `5M`.
   - `sita` (*Sita Aset*, `3M`) ×3 — curi 1 properti dari set **belum lengkap** milik 1 lawan.
   - `tukar` (*Tukar Paksa*, `3M`) ×2 — tukar 1 properti dari set **belum lengkap** milikmu dengan 1 properti dari set **belum lengkap** milik 1 lawan.
   - `ambilAlih` (*Ambil Alih*, `5M`) ×1 — curi 1 set distrik **lengkap** milik 1 lawan!
   - `tolak` (*Tolak Mentah!*, `4M`) ×3 — batalkan aksi/tagihan yang menargetkanmu (gratis dari tangan, bisa dibalas dengan `tolak` lain).

### 2.3 Aturan Main Inti
- **Deal Awal:** Setiap pemain mendapat **5 kartu**; giliran pertama langsung dimulai dan pemain pertama otomatis menarik **2 kartu**.
- **Awal Giliran Berikutnya:** Otomatis tarik **2 kartu** (atau **5 kartu** bila tangan kosong). Jika dek habis, `discardPile` dikocok ulang (Fisher-Yates) menjadi dek baru.
- **Batas Aksi per Giliran:** Maksimal **3 kartu dimainkan** (`cardsPlayed < 3`). Memindah warna wildcard di meja (`jk:moveWildcard`) **gratis** (tidak menambah `cardsPlayed`).
- **Simpan ke Bank (`jk:playBank`):** Berlaku untuk kartu `money`, `rentDual`, `rentWild`, dan semua kartu aksi (`value > 0`). Kartu `property` dan `wildcard` tidak bisa masuk Bank.
- **Pembayaran (`jk:respondPay`):**
  - Target memilih subset kartu dari `bank` dan/atau `properties` miliknya.
  - Valid jika total nilai terpilih ≥ tagihan, **atau** seluruh kartu di `bank` + `properties` sudah dipilih (termasuk `cardIds: []` jika tidak punya aset sama sekali). Tidak ada kembalian.
  - Kartu non-properti masuk ke `bank` penerima; kartu properti/wildcard masuk ke `properties` penerima (wildcard ditempatkan ke distrik valid terbaik penerima).
- **Rantai *Tolak Mentah!* (`tolakChain`):**
  - Saat target memainkan `jk:respondTolak` (membuang 1 kartu `tolak` dari tangan ke `discardPile`), `pendingAction.tolakChain` dibuat dengan `{ initiatorTargetId: targetId, responderId: sourcePlayerId, depth: 1 }`.
  - Penyerang (`sourcePlayerId`) kini bisa menjawab `jk:respondAccept` (aksi terhadap `initiatorTargetId` dibatalkan; `initiatorTargetId` ditandai selesai merespons) atau `jk:respondTolak` (`depth: 2`, `responderId: initiatorTargetId`).
  - Rantai bisa berlanjut selama kedua pihak memegang kartu `tolak`: ketika `responderId` menekan `jk:respondAccept`, jika `depth` ganjil → aksi terhadap `initiatorTargetId` dibatalkan; jika `depth` genap → aksi terhadap `initiatorTargetId` dieksekusi (untuk aksi aset langsung transfer; untuk tagihan bayar, `tolakChain` ditutup dan target kembali memilih kartu bayar).
- **Akhir Giliran & Discard:** Jika `hand.length > 7` saat pemain memanggil `jk:endTurn` (atau otomatis saat `cardsPlayed === 3` dan `pendingAction === null`), fase masuk `'discard'` hingga `hand.length <= 7`, lalu giliran berpindah ke pemain berikutnya dan menarik kartu awal giliran.
- **Kondisi Menang:** Dicek setelah setiap penempatan properti, pembayaran, sita/tukar/ambil alih, dan pindah wildcard. Pemain pertama yang memiliki **≥ 3 set distrik lengkap dengan warna berbeda** (`distinctCompleteColors >= 3`) langsung menang!

---

## 3. Kontrak Tipe, Engine Modular & Integrasi Server

### 3.1 Perubahan `shared/types.ts`
- Perluas `GameType`:
  ```ts
  export type GameType = 'snakes-ladders' | 'hangman' | 'sea-battle' | 'minesweeper' | 'juragan-kota';
  ```
- Tambah tipe Juragan Kota: `DistrictColor`, `JuraganCardType`, `JuraganCard`, `DistrictSet`, `JuraganTolakChain`, `JuraganPendingAction`, `JuraganPlayerView`, `JuraganKotaView`.
- Tambah 9 aksi ber-prefix `jk:` pada `GameAction`:
  - `jk:playBank` (`{ cardId: string }`)
  - `jk:playProperty` (`{ cardId: string; color: DistrictColor }`)
  - `jk:moveWildcard` (`{ cardId: string; toColor: DistrictColor }`)
  - `jk:playAction` (`{ cardId: string; color?: DistrictColor; targetPlayerId?: string; targetCardId?: string; myCardId?: string; targetColor?: DistrictColor }`)
  - `jk:respondPay` (`{ cardIds: string[] }`)
  - `jk:respondAccept`
  - `jk:respondTolak`
  - `jk:discard` (`{ cardIds: string[] }`)
  - `jk:endTurn`

### 3.2 Struktur Modular Engine (`server/src/games/juragan-kota/`)
```
server/src/games/juragan-kota/
├── deck.ts     # 8 distrik, konstanta sewa/ukuran, createDeck() 80 kartu, shuffle, drawCards()
├── rules.ts    # isSetComplete, getSetRent, countCompleteDistinctSets, addPropertyCard, removeAssetCard, resolvePendingEffect
├── view.ts     # juraganKotaPlayerView(state, forPlayerId), juraganKotaSpectatorView(state)
└── index.ts    # JuraganKotaEngine extends BaseGame (createInitialState, handleAction, removePlayer, auto-pass timeout)
```

### 3.3 Integrasi ke Infrastruktur GameVille
- **`server/src/games/base.ts`:** Tambah `'juragan-kota': { min: 2, max: 4 }` di `GAME_PLAYER_REQUIREMENTS` dan `'jkUpdate'` di `GameEventType`.
- **`server/src/broadcaster.ts`:** Tangani event `'jkUpdate'` di `dispatchEngineEvents` (panggil `broadcastGameState` + emit `game:action { type: 'jkUpdate', ...event.data, ...(timerMeta ?? {}) }` ke `roomId` & `spec:${roomId}`).
- **`server/src/gameService.ts`:**
  - Daftarkan `'juragan-kota': new JuraganKotaEngine()` di `engines`.
  - Tambahkan `'juragan-kota'` ke `PER_PLAYER_GAMES`.
  - Tambahkan cabang `'juragan-kota'` di `stateForClient`, `stateForSpectator`, `computeNextTurnId` (mengembalikan pemain yang sedang ditunggu saat `phase === 'actionPending'`, atau `players[currentTurn].id` saat `play`/`discard`), `isTurnTimeoutActive` (`true` saat `winner == null`), `renameEnginePlayerId` (merename ID di `players`, `pendingAction.sourcePlayerId`, `targetPlayerIds`, `respondedPlayerIds`, `tolakChain`), dan `syntheticActionFor` (`'pass'`).
- **`server/src/socketHandlers.ts`:** Tambahkan `'juragan-kota'` ke `GAME_TYPES`.
- **`server/src/bots/botRunner.ts` & `server/src/bots/strategies/juraganKotaBot.ts`:**
  - Di `findActionableBotId`: saat `instance.gameType === 'juragan-kota'` dan `phase === 'actionPending'`, ambil `responderId` aktif (`tolakChain.responderId` atau target pertama yang belum merespons); bila pemain itu `isBot`, kembalikan `{ botId: responderId, delayPhase: 'turn' }`.
  - Di `fallbackActionFor`: tambahkan `'juragan-kota'` → `{ type: 'pass' }`.
  - Implementasi pure strategy `juraganKotaBot` (`BotStrategy<JuraganKotaView>`) dan daftarkan di `server/src/bots/index.ts`.

---

## 4. Desain UI Frontend (`frontend/src/components/games/juragan-kota/`)

- **`cardMeta.ts`:** Palet 8 distrik, label Indonesia, sewa/ukuran set, dan fungsi murni `getAvailableCardModes(card, view, myId)`.
- **`GameCard.tsx`:** Visual kartu meja modern dengan pita warna distrik (tunggal, ganda diagonal/split, pelangi gradien), nilai `XM`, ikon, nama kartu, dan Framer Motion hover/selection.
- **`PlayerTablePanel.tsx`:** Kartu pemain (lawan & diri sendiri) dengan avatar, nama, badge `BOT` / giliran aktif, Bank (`💰 XM`), set lengkap (`⭐ X/3`), jumlah kartu tangan (`🃏 X`), daftar set Distrik (`LENGKAP ★`), dan tombol pindah warna wildcard di giliran sendiri.
- **`ActionModal.tsx`:** Panel aksi saat kartu tangan diklik (*Simpan ke Bank*, *Pasang Distrik* + pemilih warna wildcard, *Pakai Aksi* + pemilih target/properti legal).
- **`ResponseModal.tsx`:** Modal otomatis saat `pendingAction` menunggu respons pemain (pemilih kartu bayar Bank+Properti dengan penghitung berjalan + *Bayar Kosong* bila tanpa aset + tombol *Tolak Mentah!* / *Balas Tolak!*).
- **`DiscardModal.tsx`:** Modal pilih buang kelebihan kartu saat `phase === 'discard'`.
- **`JuraganKotaContainer.tsx`:** Meja lengkap responsif + dukungan penuh mode penonton (`isSpectator`: seluruh pemain simetris, nol kartu tangan pribadi, nol tombol aksi).
- **Wiring:** Daftarkan `'juragan-kota'` di `RoomPage` (`next/dynamic` + tombol pilih game Lobby), `publicRoomUtils.ts`, `botUtils.ts`, dan `turnUtils.ts` (mendukung `actionPending` pada `TurnStatusBar`).

---

## 5. Strategi Pengujian & Gerbang Verifikasi

1. **Server Unit Tests (`server/src/__tests__/juragan-kota.test.ts`):**
   - Deck tepat 80 kartu, 8 distrik, auto-reshuffle discard saat dek kosong.
   - Alur giliran: auto-draw 2 / 5 (tangan kosong), batas 3 aksi, wildcard move gratis, discard > 7 kartu.
   - Semua kartu aksi + pembayaran (bank/properti/bayar kosong) + rantai *Tolak Mentah!* (`depth` 1, 2, 3) + menang 3 set warna berbeda.
   - Timeout `'pass'` di fase `actionPending` dan `play`/`discard`, `removePlayer`, `renameEnginePlayerId`.
   - **Bukti anti-cheat:** `juraganKotaPlayerView` tidak membocorkan `deck` atau `hand` lawan; `juraganKotaSpectatorView` menyembunyikan seluruh `hand`.
2. **Server Bot & Integration Tests (`server/src/__tests__/juragan-kota-bot.test.ts`):**
   - Unit test heuristik `juraganKotaBot` (`play`, `discard`, `actionPending` pay & `tolak`).
   - Simulasi Socket.IO penuh manusia + bot (delay `0ms`), termasuk bot merespons `actionPending` tagihan & *Tolak Mentah!* dan spectator menonton tanpa bocoran `hand`.
3. **Frontend Unit Tests (`frontend/src/__tests__/juragan-kota-ui.test.ts`):**
   - Verifikasi `cardMeta.ts`, `resolveTurnPlayerId` (`play` & `actionPending`), `formatGameName('juragan-kota')`, dan `getMaxPlayersForGame('juragan-kota')`.
4. **Update Test Eksisting:** Perbarui `server/src/__tests__/composition.test.ts` untuk menyertakan `'juragan-kota'`.
5. **Verifikasi Penuh Sebelum Merge:** Server `tsc`/`build`/`vitest` + Frontend `tsc`/`lint`/`tsx --test`/`next build`.
