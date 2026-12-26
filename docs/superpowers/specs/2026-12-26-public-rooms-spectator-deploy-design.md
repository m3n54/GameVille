# Fase 2 — Public Rooms, Spectator Mode & Single-Container Production

**Tanggal:** 2026-12-26
**Status:** Draft untuk Review
**Cakupan:** Penemuan Ruang Publik real-time + toggle Privat/Publik untuk Host, Spectator Mode (read-only + reaksi emoji) dengan generalisasi anti-cheat `PER_PLAYER_GAMES` & `stateForSpectator`, serta konfigurasi Single-Container produksi (`Dockerfile.all-in-one`, `docker-compose.yml`, `docs/DEPLOY.md`) tanpa mengubah `Dockerfile` HF Spaces.

---

## 1. Tujuan & Batasan

### Tujuan
- Memungkinkan Host membuka ruang ke daftar **Ruang Publik** (default tetap **Privat**) agar pemain lain bisa langsung bergabung atau menonton.
- Menyediakan **Spectator Mode** yang terisolasi di channel Socket.IO `spec:${roomId}` dengan proyeksi anti-cheat tergeneralisasi (`PER_PLAYER_GAMES` + `stateForSpectator`), siap langsung dipakai oleh Game ke-5 (Kartu) pada Fase 3.
- Menyediakan paket deploy **Single-Container All-in-One** (`Dockerfile.all-in-one` + `docker-compose.yml` + `docs/DEPLOY.md`) satu origin tanpa ngrok dan tanpa dependency tambahan (Express/Socket.IO native di port publik meneruskan rute halaman ke Next.js standalone internal).

### Di Luar Cakupan (YAGNI)
- Penonton tidak bisa chat dan tidak bisa mengirim aksi permainan (hanya read-only + reaksi emoji).
- Tidak mengubah `Dockerfile` root yang digunakan Hugging Face Spaces backend-only.
- Tidak ada pendaftaran akun/auth atau database eksternal (semua state tetap in-memory).

---

## 2. Kontrak Data & Event (`shared/types.ts`)

### 2.1 Perubahan Tipe
- Tambahkan field opsional pada `Room`:
  ```ts
  isPublic?: boolean;
  ```
- Tambahkan `PublicRoomSummary`:
  ```ts
  export interface PublicRoomSummary {
    pin: string;
    name: string;
    gameType: GameType | null;
    hostNickname: string;
    playerCount: number;
    botCount: number;
    maxPlayers: number;
    spectatorCount: number;
    state: Room['state'];
    joinable: boolean;
    spectatable: boolean;
    createdAt: number;
  }
  ```
- Tambahkan `SpectateAck`:
  ```ts
  export interface SpectateAck {
    ok: boolean;
    room?: Room;
    gameState?: unknown;
    turnPlayerId?: string;
    turnRemainingMs?: number | null;
    turnDurationMs?: number;
    spectatorCount?: number;
    error?: string;
  }
  ```
- Tambahkan event baru di `ClientToServerEvents`:
  ```ts
  'room:setVisibility': (data: { isPublic: boolean }, callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  'lobby:watch': () => void;
  'lobby:unwatch': () => void;
  'room:spectate': (data: { pin: string }, callback: (ack: SpectateAck) => void) => void;
  'room:leaveSpectate': (callback?: (ack: { ok: boolean }) => void) => void;
  ```
- Tambahkan event baru di `ServerToClientEvents`:
  ```ts
  'lobby:rooms': (rooms: PublicRoomSummary[]) => void;
  'spectator:count': (count: number) => void;
  'spectate:ended': (data: { reason: string }) => void;
  ```

---

## 3. Public Rooms & Manajemen Penonton di Server

### 3.1 `server/src/rooms.ts`
- `createRoom`: menginisialisasi `isPublic: false` (default Privat).
- `setRoomVisibility(hostSocketId: string, isPublic: boolean)`:
  - Validasi: pemanggil berada di room dan `room.hostId === hostSocketId`.
  - Memperbarui `room.isPublic = isPublic` dan mengembalikan `{ ok: true, room }` atau `{ ok: false, error }`.
- `listPublicRooms(getSpectatorCount: (roomId: string) => number): PublicRoomSummary[]`:
  - Hanya menyertakan room dengan `room.isPublic === true` dan minimal 1 pemain manusia terhubung (`room.players.some((p) => !p.isBot && !p.disconnected)`).
  - `maxPlayers = maxSlotsForRoom(room)`.
  - `joinable = room.state === 'waiting' && room.players.length < maxPlayers`.
  - `spectatable = room.state === 'playing' || room.state === 'finished'`.
  - Urutan sortir: `joinable` dahulu → `playerCount` terbanyak → `createdAt` terbaru.
- **Perbaikan minor terkait slot:** perbarui pengecekan kapasitas di `joinRoom` dari hardcoded `>= 4` menjadi `>= maxSlotsForRoom(room)` agar ruang Sea Battle publik tidak menerima pemain ke-3.

### 3.2 `server/src/spectators.ts` (Modul Baru)
- Indeks O(1):
  - `SPECTATORS_BY_ROOM = new Map<string, Set<string>>()`
  - `SOCKET_TO_SPECTATE = new Map<string, string>()`
- Konstanta: `export const MAX_SPECTATORS_PER_ROOM = 20;`
- Fungsi publik:
  - `spectatorChannel(roomId: string): string` → `` `spec:${roomId}` ``
  - `addSpectator(roomId: string, socketId: string): { ok: true; count: number } | { ok: false; error: string }`
  - `removeSpectator(socketId: string): { roomId: string; count: number } | null`
  - `getSpectatorCount(roomId: string): number`
  - `getSpectatedRoom(socketId: string): string | undefined`
  - `clearRoomSpectators(roomId: string): string[]` (mengembalikan daftar `socketId` penonton yang dibersihkan agar handler bisa mengeluarkan mereka dari channel `spec:${roomId}`).

### 3.3 Generalisasi Anti-Cheat (`PER_PLAYER_GAMES` & `stateForSpectator`)
- **`server/src/games/sea-battle.ts`:**
  - Tambah `seaBattleSpectatorView(state: SeaBattleState): SeaBattlePlayerView`:
    - Jika `state.winner != null`: buka kedua papan penuh (`grid1` & `grid2`).
    - Jika masih bermain/setup: **strip `'S'` dari KEDUA grid** (`myGrid: stripShips(state.grid1)`, `enemyGrid: stripShips(state.grid2)`), `myShips: []`, `enemySunkShips: countSunk(state.ships2)`, `enemyShipsPlaced: state.ships2.length`.
- **`server/src/gameService.ts`:**
  - Ekspor `export const PER_PLAYER_GAMES: ReadonlySet<GameType> = new Set(['sea-battle']);`
  - Ekspor `export function isPerPlayerGame(gameType: string): boolean`
  - Ekspor `export function stateForSpectator(gameType: string, state: unknown): unknown`:
    - `'sea-battle'` → `seaBattleSpectatorView(...)`
    - `'minesweeper'` → `toView(...)`
    - `'hangman'` → `toHangmanView(...)`
    - lainnya → `state`
  - Tambah `'spectate'` dan `'visibility'` ke `RATE_PREFIXES`.
  - Ekspor helper `endRoomSpectators(io: IOServer, roomId: string, reason: string)` yang mem-broadcast `'spectate:ended'` ke `spectatorChannel(roomId)`, melepaskan socket dari channel tersebut, dan memanggil `clearRoomSpectators(roomId)` — dipanggil di `processPlayerExit` (saat room dihapus) dan `sweepRooms`.
- **`server/src/broadcaster.ts`:**
  - Tambah tipe `SpectatorProjector = (gameType: string, state: unknown) => unknown`.
  - Tambah `broadcastGameState(io, instance, projectState, projectSpectatorState, isPerPlayer)`:
    - Ke pemain (`roomId`): per-player projection (skip `isBot`) jika `isPerPlayer`, else `io.to(roomId).emit('game:state', ...)`.
    - Ke penonton (`spec:${roomId}`): selalu `io.to(spectatorChannel(roomId)).emit('game:state', projectSpectatorState(...))`.
  - Di `broadcastGameOver` dan `dispatchEngineEvents`, gunakan `broadcastGameState` dan kirim event publik (`game:action`, `game:over`) ke `io.to(instance.roomId).to(spectatorChannel(instance.roomId))`.

### 3.4 Socket Handlers & HTTP Introspection (`server/src/socketHandlers.ts`, `server/src/index.ts`)
- **Public Lobby Watchers:**
  - `lobby:watch`: `socket.join('lobby:watchers')` dan langsung emit `'lobby:rooms'` dengan `listPublicRooms(getSpectatorCount)`.
  - `lobby:unwatch`: `socket.leave('lobby:watchers')`.
  - `broadcastPublicRooms(io)`: hitung `summaries = listPublicRooms(getSpectatorCount)`; hanya emit ke `'lobby:watchers'` bila `JSON.stringify(summaries)` berubah dari snapshot terakhir. Dipanggil pada perubahan visibilitas, join/leave, add/remove bot, `game:select`, `game:start`, `rematch`, `game:over`, `returnToLobby`, spectate/leaveSpectate, dan disconnect.
- **`room:setVisibility`:** Host-only, rate-limited (`visibility`, 10/10s). Jika diubah menjadi `false`, panggil `endRoomSpectators(io, room.id, 'Ruang dijadikan privat oleh host')`. Broadcast `room:state` ke `room.id` dan panggil `broadcastPublicRooms(io)`.
- **`room:spectate`:** Rate-limited (`spectate`, 15/60s). Tolak bila payload bukan PIN valid, socket sudah menjadi pemain aktif (`findByPlayer(socket.id)`), room tidak ada, `!room.isPublic`, `room.state === 'waiting'`, atau spectator penuh (20). Jika sebelumnya menonton room lain, keluar dari room lama dulu. Join `spec:${room.id}`, emit `'spectator:count'` ke `room.id` & `spec:${room.id}`, panggil `broadcastPublicRooms(io)`, dan kembalikan `SpectateAck` berisi `stateForSpectator(...)` + timer metadata.
- **`room:leaveSpectate` & `disconnect`:** Hapus dari `spectators.ts`, `socket.leave(spec:${roomId})`, update `'spectator:count'`, dan panggil `broadcastPublicRooms(io)`.
- **`room:returnToLobby`:** Saat host mengembalikan room ke `'waiting'`, panggil `endRoomSpectators(io, room.id, 'Permainan kembali ke lobby')` dan `broadcastPublicRooms(io)`.
- **`reaction:send`:** Izinkan baik pemain (`findByPlayer`) maupun penonton (`getSpectatedRoom`), dengan rate limit sama (`10/10s`). Broadcast `'reaction:received'` ke `io.to(roomId).to(spec:${roomId})` (dengan `nickname: '👁️ Penonton'` untuk penonton).
- **`chat:message`:** Tetap pemain-only (tidak dikirim ke `spec:${roomId}` dan tidak bisa dikirim penonton).
- **HTTP (`server/src/index.ts`):**
  - `GET /api/rooms/public` mengembalikan JSON `listPublicRooms(getSpectatorCount)`.
  - `GET /health` mengembalikan `{ status: 'ok', rooms: listRooms().length }`.

---

## 4. Integrasi Frontend

### 4.1 Helper & Socket (`frontend/src/lib/socket.ts`, `frontend/src/lib/publicRoomUtils.ts`)
- Di `frontend/src/lib/socket.ts`: ekstrak `resolveServerUrl(envUrl?: string, windowOrigin?: string): string` agar `NEXT_PUBLIC_SERVER_URL === 'same-origin'` mengembalikan `windowOrigin || ''` (tanpa warning produksi).
- Di `frontend/src/lib/publicRoomUtils.ts`: helper murni label game (`formatGameName`), status room (`Menunggu` / `Sedang Main` / `Selesai`), dan pemisahan aksi `Gabung` vs `Tonton`.

### 4.2 Hook `useRoom` (`frontend/src/hooks/useRoom.ts`)
- Tambahkan state `isSpectator: boolean`, `spectatorCount: number`, `spectateEndedReason: string | null`.
- Tambahkan aksi:
  - `setRoomVisibility(isPublic: boolean)` → emit `'room:setVisibility'`.
  - `spectateRoom(pin, onGameState?, onSettled?)` → emit `'room:spectate'`, menyimpan `room` & menandai `isSpectator: true`.
  - `leaveSpectate()` → emit `'room:leaveSpectate'` & reset store.
- Dengarkan `'spectator:count'` dan `'spectate:ended'`.

### 4.3 Komponen & Halaman
- **`PublicRoomList.tsx` (`frontend/src/components/lobby/PublicRoomList.tsx`):**
  - Subscribe `'lobby:watch'` saat mount (`'lobby:unwatch'` saat unmount) dan dengarkan `'lobby:rooms'`.
  - Tampilkan daftar kartu room publik (nama ruang, badge game, `X/Y pemain`, jumlah bot bila >0, `👁️ N` penonton bila >0, serta tombol **Gabung** untuk `joinable` atau **👁️ Tonton** untuk `spectatable`).
- **`HomePage` (`frontend/src/app/page.tsx`) & `JoinRoom.tsx`:**
  - Render `<PublicRoomList>` di bawah kartu Buat/Masuk Ruang.
  - Klik **Gabung** mengisi `selectedPin` pada `<JoinRoom>` (sinkronisasi via `useEffect` di `JoinRoom.tsx` agar PIN langsung terisi) dan scroll halus ke form Masuk Ruang.
  - Klik **👁️ Tonton** navigasi ke `/room/${pin}?spectate=1`.
- **`RoomPage` (`frontend/src/app/room/[pin]/page.tsx`) & `SeaBattleContainer.tsx`:**
  - Bungkus komponen pembaca `useSearchParams` dalam `<Suspense>` (syarat Next.js 14 App Router).
  - Di Lobby (`waiting`): tampilkan tombol toggle **`🔒 Privat`** / **`🌐 Publik`** untuk Host (atau badge statis untuk non-host) dan badge jumlah penonton saat bermain.
  - Saat `?spectate=1`: panggil `spectateRoom(pin)` (bukan `syncRoom`), tampilkan banner **"👁️ Mode Penonton — Hanya Melihat"** + counter `👁️ N` + tombol **"← Keluar Menonton"**, sembunyikan `ChatBox`, tetap tampilkan `EmojiReactions`, dan tampilkan layar pemberitahuan bila `'spectate:ended'` diterima.
  - Di `SeaBattleContainer.tsx`: tambahkan prop opsional `isSpectator?: boolean` — saat `true`, sembunyikan kontrol penempatan kapal, nonaktifkan klik kedua grid (`interactive={false}`), tampilkan judul netral `"Armada {P1}"` vs `"Armada {P2}"`, dan pesan feedback tembakan netral.

---

## 5. Single-Container Production & Dokumentasi Deploy

### 5.1 Optional Internal Proxy di `server/src/index.ts`
- Baca `const NEXT_INTERNAL_URL = process.env.NEXT_INTERNAL_URL?.trim();`.
- Bila diset (hanya pada mode `Dockerfile.all-in-one`):
  - Pada mode single-origin (`NEXT_INTERNAL_URL` terisi), izinkan juga origin yang `parsed.host` cocok dengan header `Host` (atau `X-Forwarded-Host`) pada request Express/Socket.IO agar berjalan mulus di IP VPS, domain custom, maupun Cloudflare Tunnel tanpa melonggarkan kebijakan cross-origin.
  - Tambahkan middleware fallback paling akhir di Express untuk meneruskan request HTTP (selain `/health`, `/api/*`, `/socket.io/*`) ke `NEXT_INTERNAL_URL` menggunakan `http.request` bawaan Node (streaming header, status, dan body; menangani error upstream dengan `502 Bad Gateway` aman tanpa stack trace).

### 5.2 Docker & Compose Files
- **`Dockerfile` (root):** Tidak diubah (tetap backend-only untuk Hugging Face Spaces).
- **`Dockerfile.all-in-one`:** Multi-stage `node:20-alpine` build `server` + `frontend` (`NEXT_PUBLIC_SERVER_URL=same-origin`, `output: 'standalone'`), copy `scripts/start-all-in-one.sh`, expose `3000`, dan `HEALTHCHECK` ke `http://127.0.0.1:3000/health`.
- **`scripts/start-all-in-one.sh`:** Menjalankan Next.js standalone (`HOSTNAME=127.0.0.1 PORT=3002 node /app/frontend/server.js`) dan Express/Socket.IO (`PORT=${PORT:-3000} NEXT_INTERNAL_URL=http://127.0.0.1:3002 node /app/server/dist/server/src/index.js`), dengan trap `SIGTERM`/`SIGINT` untuk graceful shutdown kedua proses.
- **`docker-compose.yml`:** Build dari `Dockerfile.all-in-one`, port `3000:3000`, `restart: unless-stopped`, healthcheck.
- **`docs/DEPLOY.md`:** Panduan ringkas deploy Single-Container (Docker Compose di VPS / Oracle Free Tier ARM / homelab + Cloudflare Tunnel) dan catatan backward-compatibility Vercel + HF Spaces.

---

## 6. Strategi Pengujian & Gerbang Verifikasi

1. **Server Integration Test (`server/src/__tests__/public-spectate.test.ts`):**
   - Toggle visibility (host-only, non-host ditolak, push real-time ke `lobby:watchers`, filter room privat/kosong, urutan sortir `joinable` > `spectatable`).
   - `GET /api/rooms/public` dan `/health` mengembalikan data akurat.
   - `room:spectate` validasi (tolak privat, waiting, penuh 20, pemain aktif; terima public playing/finished; update `spectator:count`).
   - **Bukti Anti-Cheat Spectator:** `seaBattleSpectatorView` & broadcast `game:state` ke spectator mengandung nol `'S'` di kedua grid dan `myShips: []`; Minesweeper tanpa `hasBomb`; Hangman tanpa `word`.
   - Penonton ditolak di `game:action` & `chat:message`, diizinkan di `reaction:send` (terima nickname `'👁️ Penonton'`).
   - Host ubah ke privat atau room selesai/tutup → penonton menerima `'spectate:ended'`.
2. **Frontend Unit Test (`frontend/src/__tests__/public-spectate-ui.test.ts`):**
   - `resolveServerUrl` untuk `'same-origin'`, URL eksplisit, dan fallback default.
   - Helper `publicRoomUtils.ts` (label game, status, aksi join/spectate).
3. **Verifikasi Penuh Sebelum Merge:**
   - Server: `npx tsc --noEmit`, `npm run build`, `npm test` (100% lulus).
   - Frontend: `npx tsc --noEmit`, `npm run lint`, `tsx --test` semua test file, `npm run build` (0 error/warning).
