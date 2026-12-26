# Fase 1 — Sistem Bot AI Generik untuk GameVille

**Tanggal:** 2026-12-26
**Status:** Draft untuk Review
**Cakupan:** Fondasi Bot AI generik di server + strategi AI adil untuk 4 game aktif (*Ular Tangga, Sea Battle, Minesweeper, Hangman*) + kontrol tambah/hapus bot di Lobby.

---

## 1. Tujuan & Batasan

### Tujuan
- Memungkinkan pemain memainkan seluruh 4 game GameVille secara solo (1 manusia + 1–3 bot) maupun mengisi slot kosong di room multiplayer.
- Membangun fondasi `BotRunner` + `BotStrategy` registry yang terisolasi dan dapat langsung dipakai ulang oleh Game ke-5 (Kartu) pada Fase 3 tanpa mengubah arsitektur.
- Menjamin **keadilan struktural (anti-cheat by design)**: setiap strategi bot hanya menerima proyeksi state client (`stateForClient`), sehingga mustahil mengintip posisi kapal lawan, lokasi bom Minesweeper, atau kata rahasia Hangman.

### Di Luar Cakupan (YAGNI)
- Tidak ada pilihan tingkat kesulitan atau kecepatan bot di Lobby (satu profil "Adil & Natural" dengan jeda 800–1400 ms).
- Tidak ada auto-takeover bot saat pemain manusia disconnect di tengah permainan (tetap mengikuti grace period 60 detik yang sudah ada).
- Tidak ada bot-only room (room tanpa manusia otomatis dibersihkan).

---

## 2. Model Data & Kontrak Socket

### 2.1 Perubahan `shared/types.ts`
- Tambahkan field opsional pada `Player`:
  ```ts
  isBot?: boolean;
  ```
- Tambahkan dua event baru di `ClientToServerEvents`:
  ```ts
  'bot:add': (callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  'bot:remove': (data: { botId: string }, callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  ```

### 2.2 Aturan Manajemen Bot di `server/src/rooms.ts`
- **Identitas Bot:**
  - `id`: `` `bot:${uuidv4()}` `` (tidak pernah didaftarkan di `SOCKET_TO_ROOM` atau `SEAT_TOKENS`).
  - `nickname`: dipilih dari daftar nama default (`['Bot Budi', 'Bot Sinta', 'Bot Raka', 'Bot Naya', 'Bot Dito', 'Bot Lala']`) yang belum dipakai di `room.players` (case-insensitive), dengan fallback `Bot #N`.
  - `emoji`: `'🤖'`.
  - `color`: diambil dari palet warna tetap yang berbeda dari warna pemain yang sudah ada di room.
  - `isHost: false`, `isReady: true`, `isBot: true`.
- **`addBotToRoom(hostSocketId: string)`:**
  - Validasi: pemanggil adalah `room.hostId`, `room.state === 'waiting'`, dan `room.players.length < maxSlotsForRoom(room)`.
  - `maxSlotsForRoom(room)`: `room.gameType ? GAME_PLAYER_REQUIREMENTS[room.gameType].max : 4`.
  - Mengembalikan `{ ok: true, room, bot }` atau `{ ok: false, error }`.
- **`removeBotFromRoom(hostSocketId: string, botId: string)`:**
  - Validasi: pemanggil adalah `room.hostId`, `room.state === 'waiting'`, target ditemukan di `room.players` dengan `p.isBot === true`.
  - Menghapus bot dari `room.players` dan mengembalikan `{ ok: true, room }` atau `{ ok: false, error }`.
- **Invarian Host & Cleanup di `leaveRoom(socketId)`:**
  - **Bot tidak pernah menjadi Host:** Saat host keluar, cari pemain manusia pertama (`room.players.find((p) => !p.isBot)`). Hanya manusia yang dapat dipromosikan menjadi `hostId`.
  - **Bot-only room otomatis dibersihkan:** Jika setelah `splice` tidak ada lagi pemain manusia (`room.players.length > 0 && room.players.every((p) => p.isBot)`), hapus seluruh room dari `ROOMS`, `PIN_TO_ROOM`, dan `SEAT_TOKENS`, serta kembalikan `{ roomId: room.id, roomDeleted: true }` agar pemanggil dapat membersihkan `GAMES` dan membatalkan timer bot.
  - Perilaku F9 untuk room kosong tanpa bot (`room.players.length === 0 && room.state === 'finished'`) dipertahankan apa adanya.
- **Invarian `resetRoomForNewGame(roomId)` & `setGameType(...)`:**
  - Saat me-reset readiness, pemain manusia di-set `isReady = false`, sedangkan bot **tetap `isReady = true`**.
- **Invarian `canStartGame(roomId)`:**
  - Tetap mensyaratkan `room.players.length >= 2`, `room.gameType !== null`, semua non-host `isReady`, dan minimal ada 1 pemain manusia (`room.players.some((p) => !p.isBot)`).

### 2.3 Socket Handlers (`server/src/socketHandlers.ts`)
- Daftarkan `'bot:add'` dan `'bot:remove'` dengan wrapper `safeHandler` dan rate-limiter `allowEvent(\`bot:${socket.id}\`, 20, 10_000)` (prefix `'bot'` ditambahkan ke `RATE_PREFIXES` di `gameService.ts` agar dibersihkan saat disconnect).
- Saat berhasil: broadcast `io.to(room.id).emit('player:update', room.players)` dan kirim ack `{ ok: true }`.
- Saat gagal: kirim ack `{ ok: false, error }` (dan bila callback tidak dikirim, emit `room:error`).

---

## 3. Arsitektur `BotRunner` & Siklus Hidup

### 3.1 Struktur Modul `server/src/bots/`
```
server/src/bots/
├── types.ts                   # Kontrak BotStrategy & BotDelayFn
├── index.ts                   # Registry strategies per GameType
├── botRunner.ts               # Scheduler per room, execution pipeline, cleanup
└── strategies/
    ├── snakesLaddersBot.ts    # Pure function: SnakesLaddersState -> GameAction
    ├── seaBattleBot.ts        # Pure function: SeaBattlePlayerView -> GameAction
    ├── minesweeperBot.ts      # Pure function: MinesweeperView -> GameAction
    └── hangmanBot.ts          # Pure function: HangmanView -> GameAction
```

### 3.2 Kontrak `BotStrategy`
```ts
export interface BotStrategy<TView = unknown> {
  gameType: GameType;
  decideAction(view: TView, botId: string): GameAction | null;
}
```
- Setiap strategi adalah fungsi murni (*pure function*) tanpa akses ke `ROOMS`, `GAMES`, atau state internal engine.
- `botRunner.ts` memanggil `stateForClient(instance.gameType, instance.state, botId)` sebelum meneruskan hasilnya ke `strategy.decideAction(...)`.

### 3.3 Penentuan Bot Aktif & Fase Khusus
Fungsi `findActionableBotId(instance, room)` menentukan bot mana yang perlu beraksi saat ini:
1. Jika game sudah memiliki `winner` → kembalikan `null`.
2. **Sea Battle pada `phase === 'setup'`:** Cari seat (`player1Id` atau `player2Id`) yang `isBot === true` dan armadanya (`ships1` / `ships2`) masih kosong. Mengembalikan bot tersebut agar bot langsung menempatkan kapal (`autoPlace`) secara paralel saat pemain manusia menata kapalnya.
3. **Hangman / Minesweeper pada `phase === 'config'`:** Kembalikan `null` (Host manusia mengatur konfigurasi terlebih dahulu).
4. **Fase bermain normal:** Ambil `currentId = computeNextTurnId(instance)`. Jika `room.players.find((p) => p.id === currentId)?.isBot === true`, kembalikan `currentId`; selain itu `null`.

### 3.4 Scheduler, Delay & Eksekusi (`botRunner.ts`)
- `BOT_TIMERS = new Map<string, NodeJS.Timeout>()` menjamin maksimal **1 timer aktif per `roomId`**.
- **Delay default:**
  - Setup Sea Battle (`phase === 'setup'`): `600–900 ms`.
  - Giliran bermain normal: `800–1400 ms`.
  - Delay dapat di-override via `setBotDelayProvider(fn)` (dan `resetBotDelayProvider()`) agar unit & integration test berjalan deterministik dengan delay `0 ms`.
- **Titik pemanggilan `scheduleBotTurnIfNeeded(io, roomId)`:**
  1. Akhir `launchGame()` (`game:start` / `game:rematch`)
  2. Akhir `game:action` setelah `dispatchEngineEvents()`
  3. Akhir `processTimeouts()`, `finishImmediateMidGameExit()`, dan `restoreMidGameSeat()` (saat giliran jatuh ke bot atau pemain manusia baru selesai refresh)
  4. Akhir eksekusi langkah bot sendiri (untuk giliran bot beruntun atau chain mode *Tantangan* Minesweeper)
- **Eksekusi saat timer menyala (`executeBotStep`):**
  1. Hapus handle dari `BOT_TIMERS`.
  2. Re-validasi `room = getRoom(roomId)`, `instance = GAMES.get(roomId)`, `room.state === 'playing'`, dan `botId = findActionableBotId(instance, room)`. Jika tidak valid, berhenti diam.
  3. Pastikan masih ada minimal 1 pemain manusia yang terhubung (`room.players.some((p) => !p.isBot && !p.disconnected)`); jika semua manusia sedang grace-reconnect, bot dijeda dan otomatis dilanjutkan saat `restoreMidGameSeat()` terpanggil.
  4. Hitung `projected = stateForClient(instance.gameType, instance.state, botId)` dan `action = strategy.decideAction(projected, botId)`.
  5. Jalankan `engine.handleAction(instance.state, botId, action)`.
  6. **Safety fallback anti-macet:** Jika `action === null`, strategi melempar exception, atau `handleAction` hanya menghasilkan `error`:
     - Untuk `minesweeper` atau `sea-battle` saat `phase === 'playing'`, coba fallback tunggal `{ type: 'pass' }`.
     - Jika fallback juga gagal (atau tidak berlaku), catat `console.error` dan hentikan penjadwalan ulang agar tidak terjadi infinite loop (`TURN_TIMEOUT_MS` menjadi pengaman terakhir).
  7. Jika berhasil: perbarui `instance.lastActionAt = Date.now()`, panggil `dispatchEngineEvents(...)` (jalur yang sama persis dengan manusia), lalu panggil `scheduleBotTurnIfNeeded(io, roomId)`.
- **Cleanup & Performa:**
  - `cancelBotTurn(roomId)` dipanggil di `onAfterGameOver`, `processPlayerExit` ketika room dihapus, `deleteRoom`, dan `cancelAllBotTurns()` dipanggil di `stopAllSweepers()` (`SIGTERM`/`SIGINT`).
  - Di `broadcastPerPlayerState` ([server/src/broadcaster.ts](file:///c:/Menza/Web%20Game/server/src/broadcaster.ts)), lewati pemain dengan `player.isBot === true` karena bot tidak memiliki socket.

---

## 4. Strategi AI Adil per Game

### 4.1 Ular Tangga (`snakesLaddersBot.ts`)
- Input: `SnakesLaddersState`.
- Jika `state.winner !== null` atau `state.players[state.currentTurn]?.id !== botId` → `null`.
- Mengembalikan `{ type: 'roll' }`.

### 4.2 Sea Battle (`seaBattleBot.ts`)
- Input: `SeaBattlePlayerView` (`enemyGrid` hanya berisi `' '`, `'H'`, `'M'`; `'S'` sudah di-strip).
- **Fase `setup`:** Jika `view.myShips.length === 0` → `{ type: 'autoPlace' }`.
- **Fase `playing`:** Jika `view.currentTurn !== botId` → `null`.
  1. **Target Mode (Line Extension):** Cari semua sel `'H'` pada `enemyGrid`. Jika ada ≥2 sel `'H'` bersebelahan secara horizontal (atau vertikal) yang masih memiliki sel `' '` pada perpanjangan garisnya, pilih salah satu sel ujung tersebut.
  2. **Target Mode (Orthogonal Hunt):** Jika ada sel `'H'` yang punya tetangga ortogonal (atas/bawah/kiri/kanan) berstatus `' '`, pilih acak salah satunya.
  3. **Hunt Mode (Checkerboard):** Kumpulkan semua sel `' '` dengan `(r + c) % 2 === 0` dan pilih acak salah satunya; bila kosong, pilih acak dari seluruh sel `' '` yang tersisa.
- Mengembalikan `{ type: 'fire', payload: { row, col } }`.

### 4.3 Minesweeper (`minesweeperBot.ts`)
- Input: `MinesweeperView` (`cells[r][c]` hanya memiliki `state` dan `adjacent` untuk sel terbuka).
- Jika `view.phase !== 'playing'` atau `view.winner !== null` atau `view.playerOrder[view.currentTurn] !== botId` → `null`.
- **Langkah Pertama (belum ada sel `'revealed'`):** Pilih sel di dekat pusat papan (`Math.floor(rows / 2)`, `Math.floor(cols / 2)`) yang masih `'hidden'` untuk memaksimalkan efek *first-click 3×3 safe zone*.
- **Single-Cell Constraint Solver:** Untuk setiap sel `'revealed'` dengan `adjacent > 0`, kumpulkan tetangga `hidden` dan `flagged` (8 arah):
  1. **Pasti Aman:** Jika `flagged.length === cell.adjacent` dan `hidden.length > 0` → kembalikan `{ type: 'reveal', payload: { row, col } }` pada salah satu `hidden`.
  2. **Pasti Bom:** Jika `flagged.length + hidden.length === cell.adjacent` dan `hidden.length > 0` → catat kandidat `{ type: 'toggleFlag', payload: { row, col } }`.
- **Prioritas Eksekusi:**
  1. Jika ada sel **Pasti Aman** → `reveal` sel tersebut.
  2. Jika sedang dalam rantai mode *Tantangan* (`view.chainActive === true`) dan tidak ada sel Pasti Aman → kembalikan `{ type: 'pass' }` agar tidak merusak rantai/meledakkan tim.
  3. Jika ada sel **Pasti Bom** → `toggleFlag` sel tersebut.
  4. **Fallback Tebakan Teraman:** Hitung skor risiko tiap sel `'hidden'` sebagai nilai maksimum `(neighbor.adjacent - neighborFlagged) / neighborHidden` dari semua tetangga terbukanya (sel tanpa tetangga terbuka memakai probabilitas dasar sisa bom dibagi sisa sel tertutup), lalu `reveal` sel dengan risiko terendah.

### 4.4 Hangman (`hangmanBot.ts`)
- Input: `HangmanView` (tanpa field `word`).
- Jika `view.phase !== 'playing'` atau `view.winner !== null` atau `view.playerOrder[view.currentTurn] !== botId` → `null`.
- Daftar frekuensi huruf alami per bahasa:
  - `'id'`: `['A','N','E','I','R','T','K','S','U','M','G','L','P','D','O','B','H','J','C','Y','W','F','V','Z','X','Q']`
  - `'en'`: `['E','A','R','I','O','T','N','S','L','C','U','D','P','M','H','G','B','F','Y','W','K','V','X','Z','J','Q']`
- Saring huruf yang belum ada di `view.guessedLetters`, ambil maksimal 3 teratas, dan pilih salah satunya secara acak (natural, tidak mengintip kamus `WORDS`).
- Mengembalikan `{ type: 'guess', payload: { letter } }`.

---

## 5. Integrasi Frontend (Lobby & Indikator Bot)

### 5.1 Helper Murni (`frontend/src/lib/botUtils.ts`)
- `getMaxPlayersForGame(gameType: GameType | null): number` → `2` untuk `'sea-battle'`, `4` untuk lainnya/null.
- `canAddBot(players: Player[], gameType: GameType | null, isHost: boolean, roomState: Room['state']): boolean` → `isHost && roomState === 'waiting' && players.length < getMaxPlayersForGame(gameType)`.

### 5.2 Hook `useRoom` (`frontend/src/hooks/useRoom.ts`)
- Tambahkan `addBot: () => void` dan `removeBot: (botId: string) => void` yang memanggil `'bot:add'` / `'bot:remove'` dengan ack error handling (mengisi `error` di `roomStore` jika `!res.ok`).

### 5.3 Komponen UI
- **`PlayerCard.tsx`:**
  - Tampilkan pill badge **`BOT`** kecil bila `player.isBot === true`.
  - Terima prop opsional `canRemove?: boolean` dan `onRemove?: () => void`; saat `canRemove && player.isBot`, tampilkan tombol ikon `✕` (dengan `aria-label="Hapus bot"`).
- **`PlayerList.tsx`:**
  - Terima prop opsional `maxPlayers?: number` (default `4`), `canManageBots?: boolean`, `onAddBot?: () => void`, dan `onRemoveBot?: (botId: string) => void`.
  - Header menampilkan `Pemain ({players.length}/{maxPlayers})` sejajar dengan tombol **`🤖 + Tambah Bot`** (muncul bila `canManageBots`, disable bila `players.length >= maxPlayers`).
- **`RoomPage` (`frontend/src/app/room/[pin]/page.tsx`):**
  - Teruskan `maxPlayers={getMaxPlayersForGame(room.gameType)}`, `canManageBots={isHost && room.state === 'waiting'}`, `onAddBot={addBot}`, dan `onRemoveBot={removeBot}` ke `PlayerList`.
  - Tidak ada perubahan yang diperlukan pada `TurnStatusBar` maupun 4 game container karena bot sudah hadir sebagai `Player` lengkap dengan `emoji` dan `nickname`.

---

## 6. Strategi Pengujian & Kriteria Selesai

### Pengujian Otomatis
1. **Unit test strategi (`server/src/__tests__/bot-strategies.test.ts`):**
   - Snakes & Ladders: mengembalikan `roll` saat giliran bot, `null` saat bukan giliran atau game selesai.
   - Sea Battle: `autoPlace` saat setup, line-extension & orthogonal targeting saat ada `'H'`, checkerboard hunt saat papan bersih, tidak pernah menembak ulang `'H'`/`'M'`.
   - Minesweeper: langkah pertama di pusat, `reveal` sel pasti aman, `toggleFlag` sel pasti bom, `pass` saat `chainActive === true` tanpa langkah pasti aman, fallback risiko terendah.
   - Hangman: memilih huruf belum ditebak sesuai urutan frekuensi `id`/`en`, mengembalikan `null` saat fase `config` atau bukan giliran.
2. **Integration test BotRunner & Room (`server/src/__tests__/bot-runner.test.ts`):**
   - `bot:add` / `bot:remove` host-only, batas slot Sea Battle (2) vs game lain (4), nama unik anti-tabrakan.
   - Host keluar saat ada manusia lain → host pindah ke manusia (bukan bot).
   - Semua manusia keluar → room, `GAMES`, dan timer bot langsung dibersihkan.
   - Rematch & returnToLobby → bot tetap `isReady: true`.
   - Simulasi end-to-end (delay `0 ms`) untuk Ular Tangga (1 manusia + 1 bot), Sea Battle (setup paralel bot + 1 giliran tembak), Minesweeper (setelah host `config`), dan Hangman (setelah host `config`).
3. **Unit test frontend (`frontend/src/__tests__/bot-ui.test.ts`):**
   - Verifikasi `getMaxPlayersForGame` dan `canAddBot` di semua kombinasi `isHost`, `roomState`, dan `gameType`.

### Gerbang Verifikasi Sebelum Merge
- Server: `npx tsc --noEmit`, `npm run build`, `npm test` (seluruh suite lama + baru lulus 100%).
- Frontend: `npx tsc --noEmit`, `npm run lint`, `tsx --test` (seluruh test lama + baru lulus 100%), `npm run build`.
