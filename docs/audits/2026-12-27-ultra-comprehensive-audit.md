# GameVille — Ultra Comprehensive Multi-Lens Audit Report

- **Tanggal:** 2026-12-27
- **Commit / Branch:** `bf8bd51` (`main...origin/main`, clean working tree)
- **Metode & Skill:** `ultra-review` (4 fase, 100% file coverage) + `production-audit` + `security-bounty-hunter` + `click-path-audit` + `react-performance` + `backend-patterns` + `browser-qa` + `verification-before-completion`
- **Cakupan:** Seluruh codebase (`frontend/`, `server/`, `shared/`, `scripts/`, konfigurasi Docker/Render/Next.js) + verifikasi build/lint/test + pengujian browser live (`http://localhost:3000` ↔ `http://localhost:3001`).
- **Status Kode Sumber:** Tidak ada file kode sumber yang dimodifikasi selama audit.

---

## 1. Executive Verdict & Coverage Ledger

| Dimensi Audit | Verdict / Skor | Ringkasan Utama |
| :--- | :--- | :--- |
| **Ultra Review (Codebase Gate)** | **`NO-GO`** | **6 P0 Blocker** (termasuk 1 celah P0 Seat/Host Takeover, 2 P0 UI Dead-End/Trap terverifikasi live & statis, 3 P0 Production/Infra Blocker), **16 P1 High**, **16 P2 Medium**. |
| **Production Audit** | **`58 / 100` — Risky** *(capped ≤69: tanpa rollback path; capped ≤84: tanpa CI/E2E)* | `X-Forwarded-*` dipercaya tanpa `TRUST_PROXY` pada Docker `0.0.0.0:3000`, shutdown deadlock pada HTTP keep-alive (`exit 1`), `/health` tidak mengecek Next.js, wildcard `https://*.vercel.app` terlalu luas, serta ketiadaan CI/E2E/rollback. |
| **Live Browser QA** | **`DO NOT SHIP`** *(baseline visual diff: `INCONCLUSIVE`)* | Klik `← Keluar` saat main membekukan halaman selamanya di `"Menghubungkan ke ruang..."`; tombol `Kirim` chat terpotong & overflow horizontal di desktop `1440px`; error invalid PIN bocor ke 2 form sekaligus; cacat aksesibilitas & touch target. |
| **Static & Automated Checks** | **`PASS` (Backend) / `PARTIAL` (Frontend)** | Server: `tsc` PASS, `vitest` **20/20 file (219/219 test) PASS**, `build` PASS. Frontend: `tsc` PASS, `next lint` **0 warnings/errors**, `next build` PASS (`/` 146 kB, `/room/[pin]` 155 kB). **Catatan:** 5 test di `frontend/src/__tests__/` belum terpasang di `frontend/package.json` (`node --test` gagal `ERR_MODULE_NOT_FOUND`). |

### Coverage Ledger — `101 / 101` In-Scope Files `checked` (100%)

| Kategori | Jumlah | Status |
| :--- | :---: | :--- |
| `server/src/` (non-test: `index`, `rooms`, `spectators`, `broadcaster`, `gameService`, `socketHandlers`, `corsConfig`, `types`, `bots/**` 8 file, `games/**` 9 file) | `25 / 25` | `checked` (Lens 1, 2, 3 + Verification Gate) |
| `frontend/src/` (non-test: `app/**` 3 file, `styles/globals.css`, `types/index.ts`, `hooks/**` 4 file, `lib/**` 6 file, `components/ui/**` 3 file, `lobby/**` 3 file, `room/**` 8 file, `games/**` 25 file) | `54 / 54` | `checked` (Lens 4, 5 + Verification Gate) |
| `shared/types.ts` & `scripts/start-all-in-one.sh` | `2 / 2` | `checked` (Phase 0, Lens 1, 2, 3, 6) |
| Konfigurasi, Deploy & Referensi (`Dockerfile`, `Dockerfile.all-in-one`, `docker-compose.yml`, `render.yaml`, `.dockerignore`, `.gitignore`, `frontend/{next.config.mjs,package.json,tsconfig.json,tailwind.config.ts,postcss.config.mjs,.eslintrc.json}`, `server/{package.json,tsconfig.json,vitest.config.ts}`, `README.md`, `CLAUDE.md`, `docs/{DEPLOY.md,DEPLOYMENT.md,audits/2026-09-11-comprehensive-audit.md}`) | `20 / 20` | `checked` (Lens 6 + Verification Gate) |
| **Test Suites** (`server/src/__tests__/*.test.ts` — 20 file dieksekusi live; `frontend/src/__tests__/*.test.ts` — 5 file diinspeksi) | `25 / 25` | `verified` |

---

## 2. Findings by Severity (Deduplicated & Verified)

---

### P0 — Blockers (Wajib Diperbaiki Sebelum Rilis)

#### P0-1. Seat Token Overwrite & Host/Seat Takeover via Duplicate `room:join`
- **Sumber Lensa:** Security (`CWE-287` / `CWE-639`) + Correctness (terverifikasi silang)
- **Lokasi:**
  - `server/src/rooms.ts:212-223` (`joinRoom`)
  - `server/src/socketHandlers.ts:304-316` (`room:join`)
  - `server/src/rooms.ts:448-471` (`reattachPlayer`)
  - `server/src/socketHandlers.ts:773-815` (`restoreMidGameSeat`)
- **Root Cause (Call Path):**
  1. Pada ruang `'waiting'` yang belum penuh (termasuk semua ruang publik yang `pin` & `hostNickname`-nya diekspos di `GET /api/rooms/public`), penyerang masuk lewat `socketA` dengan nickname bebas (misal `"Guest"`).
  2. Masih dari `socketA`, penyerang mengirim `room:join` kedua dengan **`pin` yang sama** tetapi `nickname: "<HostNickname>"`.
  3. `socketHandlers.ts:294` melewati `processPlayerExit` karena `prevRoom.pin === data.pin`.
  4. `joinRoom()` (`rooms.ts:212`) langsung mengembalikan `{ ok: true, room }` saat melihat `room.players.some(p => p.id === socketId)` — **sebelum** pengecekan duplikasi nickname di baris `221` dan tanpa memverifikasi `data.nickname` cocok dengan nickname `socketId`.
  5. Kembali ke `socketHandlers.ts:311-312`, handler memanggil `issueSeatToken(room.id, data.nickname.trim())` memakai input untrusted, **menimpa token milik korban** di `SEAT_TOKENS` dan mengembalikannya kepada penyerang melalui `ack({ ok: true, room, seatToken })`.
- **Failure Scenario / Minimal PoC:**
  1. `socketA` emit `room:join { pin, nickname: "Guest", color: "#111111", emoji: "😀" }` → masuk lobby.
  2. `socketA` emit `room:join { pin, nickname: "<HostNickname>", color: "#111111", emoji: "😀" }` → mendapat `seatToken` baru milik host.
  3. `socketB` emit `room:sync { pin, nickname: "<HostNickname>", seatToken }` → `reattachPlayer` memindahkan `room.hostId` ke `socketB.id` dan mengeluarkan host asli dari ruang (`socketHandlers.ts:366`). Jika token disimpan hingga korban disconnect sementara di tengah game (grace 60s), `restoreMidGameSeat` mengembalikan `gameState` rahasia korban (kartu `juragan-kota` / kapal `sea-battle`) ke penyerang.
  4. Catatan tambahan: `reattachPlayer` (`rooms.ts:466`) juga tidak menolak `existing.isBot`.
- **Concrete Fix:**
  - Di `socketHandlers.ts:310-316`, jangan pernah menerbitkan token dari `data.nickname` mentah jika socket sudah jadi anggota; ambil dari record pemain aktual (`const member = room.players.find(p => p.id === socket.id)`), dan di `rooms.ts:joinRoom`, tolak atau abaikan pergantian nickname jika `socketId` sudah berada di `room`.
  - Di `rooms.ts:reattachPlayer` dan `socketHandlers.ts:restoreMidGameSeat`, tolak jika `existing.isBot === true`, serta pertimbangkan menolak `reattachPlayer` jika `oldSocketId` masih aktif terkoneksi di `io.sockets.sockets`.

---

#### P0-2. Klik `← Keluar` Membekukan Pemain Selamanya di Layar `"Menghubungkan ke ruang..."` (Live-Verified)
- **Sumber Lensa:** Click-Path (`CLICK-PATH-001`) + Live Browser QA (terverifikasi langsung di `final_step_24.png`)
- **Lokasi:**
  - `server/src/socketHandlers.ts:345-348` (`room:leave`)
  - `server/src/gameService.ts:199` (`processPlayerExit`)
  - `frontend/src/hooks/useRoom.ts:95-118, 271-281` (`resolveMyId`, `onPlayerUpdate`, `leaveRoom`)
  - `frontend/src/app/room/[pin]/page.tsx:166-209, 332-342, 379`
- **Root Cause (Call Path):**
  1. User mengklik `← Keluar` / `🚪 Keluar Ruang` → `handleLeave()` mengosongkan state lokal dan memanggil `leaveRoom()`, yang mengirim `room:leave` lalu menyetel `roomStore` menjadi `{ room: null, myId: null }`.
  2. Di server (`socketHandlers.ts:346-347`), `processPlayerExit()` dieksekusi **sebelum** `socket.leave(room.id)`. `processPlayerExit` (`gameService.ts:199`) memancarkan `player:update` (`[]`) ke `room.id` — termasuk kembali ke socket yang sedang keluar!
  3. Di client (`useRoom.ts:113-118`), `onPlayerUpdate` tetap berjalan saat `s.room === null`, memanggil `resolveMyId([])` (`useRoom.ts:101`) yang jatuh ke fallback `socket.id`, sehingga menulis **`{ myId: socket.id }`** kembali ke `roomStore` sementara `room` tetap `null`.
  4. Sementara itu, `useEffect` mount-sync (`page.tsx:166-192`) langsung menembak `room:sync` palsu ke PIN yang baru ditinggalkan, dan timer F9 (`page.tsx:205-207`: `if (!room && !myId) setShowJoinForm(true)`) **tidak pernah terpenuhi** karena `myId` non-null!
- **Failure Scenario:**
  - Terkonfirmasi live pada pengujian browser (`http://localhost:3000/room/551326`): setelah klik `← Keluar`, pada `0ms`, `200ms`, `1000ms`, `2000ms`, hingga `4500ms+`, layar membeku permanen pada teks `"Menghubungkan ke ruang..."` dengan `0` tombol/elemen interaktif.
- **Concrete Fix:**
  1. Di `server/src/socketHandlers.ts:346-347`, panggil `socket.leave(room.id)` **sebelum** `processPlayerExit(...)` agar socket yang keluar tidak menerima `player:update` ruang lamanya.
  2. Di `frontend/src/hooks/useRoom.ts:113-118`, abaikan `player:update` jika `s.room === null` (jangan pernah menghidupkan `myId` ketika tidak sedang di dalam room).
  3. Di `frontend/src/app/room/[pin]/page.tsx`, tambahkan `leavingRoomRef` (setara `leavingSpectateRef`) untuk mencegah spurious `room:sync` setelah `handleLeave()`, dan navigasikan ke `'/'` lewat `router.push('/')` (atau jika F9 ingin dipertahankan, langsung tampilkan form JoinRoom + tombol `← Kembali ke Beranda` tanpa memicu `room:sync`).

---

#### P0-3. `Kembali ke Lobby` Menjebak Pemain Lain di Modal Game Over & Tidak Memiliki Guard Host
- **Sumber Lensa:** Click-Path (`CLICK-PATH-002`) + Security (`CWE-862`)
- **Lokasi:**
  - `frontend/src/app/room/[pin]/page.tsx:358-366, 407, 522-545`
  - `server/src/socketHandlers.ts:327-338` (`room:returnToLobby`)
- **Root Cause (Call Path):**
  1. `server/src/socketHandlers.ts:327-338` tidak memeriksa `room.hostId === socket.id`; pemain non-host mana pun dapat mengirim `room:returnToLobby` saat `room.state === 'finished'`, mereset `room.state = 'waiting'`, mengosongkan `isReady`, dan mengeluarkan seluruh penonton.
  2. Saat server memancarkan `room:state` (`state: 'waiting'`) ke seluruh anggota, `useRoom` memperbarui `roomStore.room.state`, tetapi `RoomPageContent` **tidak memiliki `useEffect` yang memantau `room?.state === 'waiting'`** untuk menutup `gameActive` dan `gameWinner`.
- **Failure Scenario:**
  - **Host klik `🔄 Kembali ke Lobby`:** Host kembali ke lobby dan menunggu Guest menekan `"Saya Siap"`, sementara Guest tetap terjebak selamanya di modal Game Over bertuliskan `"⏳ Menunggu host memulai ulang..."`.
  - **Guest klik `🔄 Kembali ke Lobby` (atau keluar saat `'finished'`):** Penonton langsung ditendang dan Host yang masih melihat modal Game Over menekan `🔁 Main Lagi` → ditolak server dengan `"Rematch hanya bisa dilakukan setelah game selesai"`.
- **Concrete Fix:**
  1. Di `frontend/src/app/room/[pin]/page.tsx`, tambahkan `useEffect` yang memantau `room?.state`: saat `room?.state === 'waiting' && (gameActive || gameWinner != null)`, reset `hasHydratedStateRef`, `hasHydratedTurnRef`, `gameActive`, `gameWinner`, `gameState`, `syncTurnMeta`, dan `isRematching`.
  2. Di `server/src/socketHandlers.ts:327-338`, tegakkan `if (room.hostId !== socket.id) return;` (atau sesuaikan UI modal Game Over agar tombol `🔄 Kembali ke Lobby` hanya ditampilkan kepada Host).

---

#### P0-4. Kepercayaan Tanpa Syarat terhadap `X-Forwarded-Host` / `X-Forwarded-Proto` + Port Docker `0.0.0.0:3000`
- **Sumber Lensa:** Production Audit + Security (`CWE-346` / `CWE-942`)
- **Lokasi:**
  - `server/src/corsConfig.ts:66-85, 169-174`
  - `server/src/index.ts:28-29, 56-57`
  - `docker-compose.yml:10-11`
- **Root Cause (Call Path):**
  - Dalam mode All-in-One (`NEXT_INTERNAL_URL` diset), `extractRequestHost`/`extractRequestProto` selalu memprioritaskan `x-forwarded-host`/`x-forwarded-proto` tanpa flag `TRUST_PROXY`, dan `createInternalProxyMiddleware` meneruskan header `x-forwarded-host`/`x-forwarded-proto` buatan klien apa adanya ke Next.js upstream (`if (!forwardedHeaders['x-forwarded-host'] ...)`).
  - Pada saat yang sama, `docker-compose.yml:11` mempublikasikan `${PORT:-3000}:3000` ke `0.0.0.0` (yang melewati firewall `ufw` Linux via `iptables` Docker).
- **Failure Scenario / PoC:**
  - Penyerang mengakses `<VPS_IP>:3000` langsung (melewati Caddy/Cloudflare Tunnel) dengan header `X-Forwarded-Host: evil.example` dan `X-Forwarded-Proto: https` → header diteruskan mentah ke Next.js (host/redirect/origin poisoning) dan meloloskan pemeriksaan same-origin CORS/Socket.IO.
- **Concrete Fix:**
  - Tambahkan env `TRUST_PROXY=true|false` (default `false`). Jika `false`, abaikan `X-Forwarded-*` di `extractRequestHost`/`extractRequestProto` dan timpa `x-forwarded-host`/`x-forwarded-proto` dari `req.headers.host`/`req.protocol` sebelum mem-proxy ke Next.js.
  - Ubah default binding di `docker-compose.yml` menjadi `${BIND_ADDR:-127.0.0.1}:${PORT:-3000}:3000` untuk deployment di belakang reverse proxy/tunnel.

---

#### P0-5. Graceful Shutdown Deadlock pada Koneksi HTTP Keep-Alive (Exit Code `1`)
- **Sumber Lensa:** Production Audit + Architecture (terverifikasi silang)
- **Lokasi:** `server/src/index.ts:108-115`
- **Root Cause (Call Path):**
  - `httpServer.closeAllConnections?.()` dipanggil **di dalam callback** `io.close(() => { ... })`. Socket.IO `io.close(cb)` memanggil `httpServer.close(cb)` yang menunggu seluruh soket TCP (termasuk koneksi HTTP/1.1 keep-alive idle dari browser/proxy Next.js) tertutup terlebih dahulu sebelum memanggil `cb`.
- **Failure Scenario:**
  - Pada setiap `docker compose down`, rolling redeploy, atau `SIGTERM` ketika masih ada tab browser terbuka dengan keep-alive idle, callback `io.close` tidak pernah terpanggil → menggantung 5 detik → `forceTimer` mematikan proses dengan `process.exit(1)`.
- **Concrete Fix:**
  - Panggil `httpServer.closeIdleConnections?.()` segera saat `handleShutdown` dimulai (di luar callback `io.close`), kirim notifikasi shutdown ke klien jika perlu, dan panggil `httpServer.closeAllConnections?.()` di dalam `forceTimer` sebelum keluar.

---

#### P0-6. Shallow `/health` Mengabaikan Kesiapan Next.js + Ketiadaan Rollback Path & Topologi Deploy Kontradiktif
- **Sumber Lensa:** Production Audit
- **Lokasi:**
  - `server/src/index.ts:69-71`, `scripts/start-all-in-one.sh:13-19`, `Dockerfile.all-in-one:50-51`, `docker-compose.yml:17-22`
  - `docs/DEPLOY.md:1-110`, `docs/DEPLOYMENT.md:1-90`, `CLAUDE.md:94-99`, `render.yaml:15`
- **Root Cause:**
  1. `start-all-in-one.sh` menyalakan Next.js (`:3002`) dan Express (`:3000`) secara bersamaan tanpa menunggu readiness Next.js, sementara `GET /health` hanya mengembalikan `{ status: 'ok', rooms }` dari Express tanpa mem-probe `NEXT_INTERNAL_URL`.
  2. `CORS_ORIGIN` di `render.yaml:15` & `CLAUDE.md:98` memakai `https://*.vercel.app` yang mengizinkan **semua** subdomain pihak ketiga di Vercel, dan tidak ada rollback path bertag image di `docs/DEPLOY.md` (sementara 3 dokumen saling bertentangan antara All-in-One Docker, Vercel+Render, dan Vercel+ngrok PC lokal).
- **Failure Scenario:**
  - Load balancer / Docker healthcheck menandai container healthy saat Next.js belum siap atau sudah hang (melayani `502 Bad Gateway` terus-menerus). Deploy rusak via `docker compose up -d --build` menimpa image tunggal tanpa versi tag untuk rollback.
- **Concrete Fix:**
  - Saat `NEXT_INTERNAL_URL` diset, buat `/health` melakukan probe ringan (timeout 1.5s) ke `NEXT_INTERNAL_URL` dan mengembalikan `503` bila gagal; tunggu port Next.js siap di `start-all-in-one.sh` sebelum menyalakan Express.
  - Persempit wildcard CORS ke pola milik proyek (misal `https://game-ville-neon-*.vercel.app` atau origin eksplisit), tetapkan 1 topologi produksi resmi, gunakan tag versi image di `docker-compose.yml`, dan dokumentasikan prosedur rollback.

---

### P1 — High (Bug Nyata, Kebocoran Resource, & Celah Keamanan/Performa Tinggi)

#### P1-1. `restoreMidGameSeat` Mengganti Player ID di Engine Tanpa Broadcast `game:state` & Tanpa Reset `lastActionAt`
- **Sumber Lensa:** Correctness (Lens 1)
- **Lokasi:** `server/src/socketHandlers.ts:793-815`, `server/src/gameService.ts:241-285`
- **Root Cause:**
  1. Saat pemain yang disconnect sementara (grace 60s) rejoin lewat `room:sync`, `restoreMidGameSeat` mengubah `oldId -> socket.id` di dalam `instance.state` melalui `renameEnginePlayerId`, tetapi hanya memancarkan `player:update` dan `game:action { type: 'turn' }` — **tidak pernah** memanggil `broadcastGameState(...)`.
  2. Baik `restoreMidGameSeat` maupun `finishImmediateMidGameExit` (`gameService.ts:241-285`) tidak menyegarkan `instance.lastActionAt = Date.now()` saat giliran berpindah atau pemain kembali.
- **Failure Scenario:**
  - Di `juragan-kota`, pemain lawan P2 masih menyimpan `oldId` di `gameState.players`; saat P2 memakai `tagih`/`sita`/`tukar`/`ambilAlih`/`rentWild` ke P1, server menolak dengan `"Target tidak valid"`.
  - Pemain yang rejoin pada detik ke-51 (total >90s sejak aksi terakhir) atau pemain berikutnya setelah leaver terkena forfeit grace menerima `turnRemainingMs: 0` dan langsung di-timeout otomatis oleh `processTimeouts` dalam 0–10 detik.
- **Concrete Fix:**
  - Panggil `socket.join(room.id)` + `broadcastGameState(...)` di `restoreMidGameSeat`. Reset `instance.lastActionAt = Date.now()` saat giliran berpindah di `finishImmediateMidGameExit` dan saat pemain yang sedang mendapat giliran pulih di `restoreMidGameSeat`.

---

#### P1-2. `JuraganKotaEngine` Memecah Distrik Warna Sama Menjadi 2 Set Tidak Lengkap Setelah Kartu Dipindah/Dibayar
- **Sumber Lensa:** Correctness (Lens 1)
- **Lokasi:** `server/src/games/juragan-kota/rules.ts:63-84` (`removeAssetCard`), `server/src/games/juragan-kota/index.ts:479-485` (`handleMoveWildcard`)
- **Root Cause:** `addPropertyCard` membuat `DistrictSet` kedua untuk warna yang sama bila set pertama sudah lengkap. Namun ketika kartu diambil dari set pertama (via `jk:moveWildcard` atau membayar utang `removeAssetCard`), kedua set yang kini sama-sama belum lengkap tidak pernah dikonsolidasi.
- **Failure Scenario:** Pemain memiliki `[{ kopi: [c1] }, { kopi: [c2] }]` (total 2 kartu `kopi`, seharusnya 1 set lengkap). `countCompleteDistinctSets` menghitung `0` (menggagalkan kemenangan), `getSetRent` menagih sewa lebih rendah, dan lawan bisa memakai `sita`/`tukar` pada properti yang seharusnya kebal.
- **Concrete Fix:** Tambahkan helper `consolidateIncompleteSets(player, color)` di `rules.ts` dan panggil di akhir `removeAssetCard` (saat `source === 'property'`) dan `handleMoveWildcard` sebelum `checkWin`.

---

#### P1-3. `MinesweeperEngine.removePlayer` Membiarkan `chainActive = true` Saat Pemain Aktif Keluar (Mode `tantangan`, 3+ Pemain)
- **Sumber Lensa:** Correctness (Lens 1)
- **Lokasi:** `server/src/games/minesweeper.ts:280-296`
- **Root Cause:** Baris `294` hanya mereset `state.chainActive = false` jika `next.length === 1`, bukan saat pemain yang keluar adalah pemain aktif (`idx === state.currentTurn`).
- **Failure Scenario:** Pada Minesweeper `tantangan` 3 pemain, P0 membuka sel aman (`chainActive = true`) lalu keluar. Giliran jatuh ke P1 dengan `chainActive` masih `true` — jika P1 adalah bot (`minesweeperBot.ts:107`), bot langsung me-`pass` gilirannya tanpa melangkah.
- **Concrete Fix:** Evaluasi `const wasActive = idx === state.currentTurn;` sebelum menggeser `currentTurn`, lalu set `if (wasActive || next.length === 1) state.chainActive = false;`.

---

#### P1-4. Kebocoran Penonton & DoS Kapasitas 1.000 Room Akibat Retensi Room `'finished'` Kosong Selama 2 Jam
- **Sumber Lensa:** Correctness + Architecture + Security (`CWE-400`, terverifikasi 3 lensa)
- **Lokasi:** `server/src/rooms.ts:8, 154, 285-288`, `server/src/gameService.ts:216-226, 529-545`
- **Root Cause:** Saat pemain terakhir meninggalkan ruang `'finished'`, `leaveRoom` (`rooms.ts:285-288`) mempertahankan ruang kosong di `ROOMS` dan langsung mengubah `room.state = 'waiting'`. Di `processPlayerExit` (`gameService.ts:216`), cek `if (room.state === 'finished')` menjadi `false` sehingga `endRoomSpectators` terlewati, dan ruang kosong bertahan 2 jam hingga `sweepRooms`.
- **Failure Scenario / PoC:**
  1. Penonton di ruang `'finished'` tidak pernah menerima `spectate:ended` dan bocor di `SPECTATORS_BY_ROOM` / `spec:<roomId>`.
  2. 2 socket dapat berulang kali membuat room `sea-battle` → start → forfeit → leave, meninggalkan 1.000 zombie room kosong tanpa koneksi terbuka → semua pengguna global mendapat `'Server sedang penuh, coba lagi nanti'` hingga 2 jam.
- **Concrete Fix:** Panggil `endRoomSpectators` selalu saat `room.players.length === 0`; hapus ruang kosong langsung atau batasi TTL ruang kosong singkat (misal 2 menit) dengan eviksi ruang kosong tertua saat mendekati `MAX_ROOMS`.

---

#### P1-5. IP Rate-Limit Bypass (Loopback Proxy) & Global Lockout (Cloud Proxy) + Lifecycle `rateBuckets`
- **Sumber Lensa:** Security (`CWE-770` / `CWE-307`) + Architecture
- **Lokasi:** `server/src/socketHandlers.ts:89-101`, `server/src/gameService.ts:505-538, 595`
- **Root Cause:**
  1. `clientIpKey` membaca `socket.handshake.address` mentah dan mengembalikan `null` untuk `127.0.0.1`/`::1`: di belakang reverse proxy lokal/Cloudflare Tunnel, IP rate limit **mati total** (bypass cukup dengan reconnect socket); di belakang cloud proxy (Render), semua user berbagi 1 IP bucket (1 penyerang mengunci semua user dengan 20 `room:create`/menit).
  2. `rateBucketSweeper` (`gameService.ts:529`) dijalankan otomatis saat import modul (tidak bisa di-restart setelah `stopAllSweepers`), tidak punya batas ukuran map, dan meng-hardcode expiry `60_000`ms.
- **Concrete Fix:** Ekstrak `rateLimiter.ts` dengan `start()`/`stop()`, expiry per-entry (`now + windowMs`), batas ukuran map, dan ekstraksi IP klien berbasis konfigurasi `TRUST_PROXY` yang aman (tanpa bypass loopback di production).

---

#### P1-6. Broadcast Amplification Tanpa Rate-Limit (`game:select`, `player:ready`, `/api/rooms/public`)
- **Sumber Lensa:** Security (`CWE-400`) + Architecture
- **Lokasi:** `server/src/socketHandlers.ts:457-464, 656-674`, `server/src/index.ts:73-75`
- **Root Cause:** `game:select` (yang memicu `broadcastPublicRooms()` ke seluruh `lobby:watchers` dengan scan penuh `ROOMS` + `JSON.stringify`), `player:ready` (yang tidak memeriksa `room.state === 'waiting'` dan menyiarkan `player:update`), `game:start`, `game:rematch`, dan `GET /api/rooms/public` tidak memiliki rate limit.
- **Failure Scenario:** Host room publik dapat meng-loop `game:select` bergantian untuk membanjiri CPU server & seluruh `lobby:watchers`; anggota mana pun dapat membanjiri `player:ready` di tengah game.
- **Concrete Fix:** Pasang `allowEvent` pada event-event tersebut, kunci `toggleReady` pada `room.state === 'waiting'`, debounce `broadcastPublicRooms()` (250–500ms), dan cache/throttle `/api/rooms/public`.

---

#### P1-7. `safeHandler` Tidak Membalas Ack Callback Saat Terjadi Exception Tak Terduga
- **Sumber Lensa:** Architecture (Lens 2)
- **Lokasi:** `server/src/socketHandlers.ts:68-81`
- **Root Cause:** Pada blok `catch`, `safeHandler` hanya mengirim `room:error` dan tidak memanggil argumen callback terakhir bila bertipe `function`.
- **Failure Scenario:** Exception sinkron (seperti `RangeError` di `verifySeatToken`, lihat P2-2) membuat klien `useRoom.ts` terjebak `submitting: true` selama 10 detik penuh hingga timeout `"Server tidak merespons"`.
- **Concrete Fix:** Jika argumen terakhir `args[args.length - 1]` adalah `function`, panggil dengan `{ ok: false, error: 'Terjadi kesalahan internal' }` (dengan guard try/catch).

---

#### P1-8. Pre-Ack `saveIdentity()` Menghapus `seatToken` Aktif Saat Create/Join Gagal
- **Sumber Lensa:** Architecture + Click-Path (`CLICK-PATH-006`)
- **Lokasi:** `frontend/src/hooks/useRoom.ts:181-185, 210-214`
- **Root Cause:** `createRoom` dan `joinRoom` memanggil `saveIdentity({ nickname, color, emoji })` (tanpa `seatToken`) sebelum menerima ack server.
- **Failure Scenario:** Pemain yang sedang punya `seatToken` aktif mencoba membuat/bergabung ke room lain lalu ditolak server → `seatToken` di `sessionStorage` sudah terhapus, sehingga `room:sync` gagal selamanya saat kembali ke room aslinya.
- **Concrete Fix:** Pindahkan `saveIdentity(...)` agar hanya dipanggil di cabang sukses ack setelah `res.seatToken` diterima.

---

#### P1-9. Mutasi In-Place di Engine Melanggar Kontrak `{ newState }` (Contoh: `sea-battle.ts`)
- **Sumber Lensa:** Architecture (Lens 2)
- **Lokasi:** `server/src/games/sea-battle.ts:275-306`, `server/src/bots/botRunner.ts:135-140`
- **Root Cause:** `sea-battle.ts:275-295` memutasi `state[targetGrid][row][col]` dan `ship.hits++` **sebelum** memeriksa `if (targetShipsArr.length === 0)` di baris `305`. Caller seperti `botRunner.ts:137` menganggap menolak `res.newState` berarti rollback aman, padahal state telah termutasi.
- **Concrete Fix:** Pindahkan seluruh validasi prakondisi (termasuk `targetShipsArr.length === 0`) ke sebelum mutasi pertama di semua engine.

---

#### P1-10. Race Hidrasi `next/dynamic` pada 4 dari 5 Game Container
- **Sumber Lensa:** Frontend Performance + Click-Path (`CLICK-PATH-004`)
- **Lokasi:** `frontend/src/app/room/[pin]/page.tsx:22-26, 246-265`, `SnakesLaddersContainer.tsx:52`, `SeaBattleContainer.tsx:48`, `MinesweeperContainer.tsx:46`, `HangmanContainer.tsx:36`
- **Root Cause:** Berbeda dengan `JuraganKotaContainer.tsx:53-58` yang memiliki `useEffect` sinkronisasi `initial -> state`, 4 container lain hanya membaca `initial` di `useState(initial)` saat mount. Jika `game:state` (atau `syncRoom` ack) diterima `RoomPageContent` saat chunk `next/dynamic` masih diunduh atau sebelum passive `useEffect` anak memasang `socket.on('game:state')`, container menerima prop `state` baru namun mengabaikannya.
- **Failure Scenario:** Papan `SnakesLadders` atau `SeaBattle` berhenti di `"Memuat papan..."` / `"Memuat game..."` hingga pemain lain bertindak atau halaman di-refresh.
- **Concrete Fix:** Tambahkan `useEffect(() => { if (initial && !gameState) setGameState(initial); }, [initial, gameState]);` (atau hook bersama `useGameState`) pada 4 container tersebut, serta tambahkan `loading` fallback pada 5 `next/dynamic(...)`.

---

#### P1-11. Stale `roomStore.room` Saat Pindah PIN Menampilkan Lobby Room Lama di URL PIN Baru
- **Sumber Lensa:** Click-Path (`CLICK-PATH-003`)
- **Lokasi:** `frontend/src/app/room/[pin]/page.tsx:195-209, 379, 577`
- **Root Cause:** Baris `196` (`if (room) everHadRoomRef.current = true;`) dan baris `379` (`if (!connected || !room || ...)`) tidak memeriksa `room.pin === pin`.
- **Failure Scenario:** Navigasi dari `/room/111111` (via Back) ke `/room/222222` merender daftar pemain Room `111111` sambil menampilkan/menyalin PIN `222222`, dan form JoinRoom tidak pernah muncul.
- **Concrete Fix:** Gunakan `const roomMatchesPin = Boolean(room && room.pin === pin);` di baris `196`, `206`, dan `379`.

---

#### P1-12. Rematch Button Race: Error Lama Langsung Membuka Kunci Tombol & Disconnect Menguncinya Permanen
- **Sumber Lensa:** Click-Path (`CLICK-PATH-005`)
- **Lokasi:** `frontend/src/app/room/[pin]/page.tsx:213-239, 309-313, 524-533`
- **Root Cause:** Klik `🔁 Main Lagi` menjalankan `setIsRematching(true); rematchGame();` tanpa `clearError()`. Jika ada `error` lama yang belum ditutup, `useEffect` baris `309-313` langsung mereset `isRematching = false` pada commit yang sama (memungkinkan klik ganda). Sebaliknya, jika koneksi putus saat rematch, `isRematching` tidak pernah direset pada reconnect effect.
- **Concrete Fix:** Panggil `clearError()` sebelum `setIsRematching(true)` dan reset `setIsRematching(false)` saat `!connected` / reconnect.

---

#### P1-13. Overflow Horizontal & Tombol `Kirim` Terpotong di Sidebar Chat Desktop `1440px` (Live-Verified)
- **Sumber Lensa:** Live Browser QA (terverifikasi pada `1440x900` saat Juragan Kota)
- **Lokasi:** `frontend/src/components/room/ChatBox.tsx:86-99`, `frontend/src/app/room/[pin]/page.tsx:457`
- **Root Cause:** `<input className="flex-1 ...">` di dalam flex container `ChatBox.tsx:86` tidak memiliki `min-w-0`. Di dalam sidebar `lg:w-80` (`320px`), `min-width: auto` bawaan `<input>` membuat `input + gap + tombol Kirim` meluber keluar batas kanan card & viewport (`rightEdge = 1445.78px > 1440px`), memotong label menjadi `"Kiri..."` dan memunculkan scrollbar horizontal.
- **Concrete Fix:** Tambahkan `min-w-0` pada `<input>` (`flex-1 min-w-0`) dan `shrink-0` pada `<button>Kirim</button>` di `ChatBox.tsx:86-99`.

---

#### P1-14. Error State & Submitting Bocor Lintas Form pada Landing Page `/` (Live-Verified)
- **Sumber Lensa:** Live Browser QA (terverifikasi saat submit PIN `000000`)
- **Lokasi:** `frontend/src/app/page.tsx:16, 40, 44`
- **Root Cause:** `HomePage` meneruskan `error` dan `submitting` tunggal dari `useRoom(socket)` ke `<CreateRoom>` dan `<JoinRoom>` sekaligus.
- **Failure Scenario:** Memasukkan PIN salah di `"Masuk Ruang"` menampilkan kotak error merah `"Kode ruang tidak valid atau ruang sudah penuh!"` secara identik di dalam card `"Buat Ruang Baru"`.
- **Concrete Fix:** Lacak form aktif (`activeForm: 'create' | 'join' | null`) di `HomePage` (atau `roomStore`) sehingga `error` dan `submitting` hanya diteruskan ke form yang memicunya.

---

#### P1-15. Performa Render & Lifecycle Frontend: `ChatBox` Terhapus Saat Transisi, Layout Thrashing 60fps di `TurnStatusBar` & `Board2D`, Overhead `motion.div` di `JuraganKota`
- **Sumber Lensa:** Frontend Performance (`react-performance`, Lens 4)
- **Lokasi:**
  - `frontend/src/app/room/[pin]/page.tsx:351, 387-390, 480, 563-564` + `ChatBox.tsx:41-43` (unmount/remount menghapus seluruh riwayat chat tiap mulai/selesai game + `scrollIntoView` menggeser viewport).
  - `frontend/src/hooks/useTurnStatus.ts:18, 264-274` + `TurnStatusBar.tsx:81-91` (`setInterval` 250ms memicu Framer Motion tween pada CSS `width` 60fps — *layout thrashing* konstan selama game).
  - `frontend/src/components/games/snakes-ladders/SnakesLaddersContainer.tsx:188-206, 290` + `Board2D.tsx:78-86, 109-137` + `PawnSVG.tsx:23-24` (referensi baru `snakes`/`ladders` + prop `currentTurn` yang tidak terpakai mematahkan `memo(Board2D)` di setiap lemparan dadu; `left`/`top` memicu reflow; `PawnSVG` menjalankan loop Framer Motion `repeat: Infinity` pada semua pion).
  - `frontend/src/components/games/juragan-kota/GameCard.tsx:285-292` + `PlayerTablePanel.tsx:62` + `ResponseModal.tsx:419` + `JuraganKotaContainer.tsx:425` (30–45 kartu statis dibungkus `<motion.div>` tanpa animasi, bank di-sort ulang pada setiap klik kartu/checkbox, listener `keydown` `ActionModal` di-rebind tiap render).
- **Concrete Fix:**
  - Pertahankan sidebar `ChatBox`/`EmojiReactions` pada posisi tree stabil (atau simpan pesan di `roomStore` per-PIN); ganti `scrollIntoView` dengan `listRef.current.scrollTop = ...`.
  - Di `TurnStatusBar`, animasikan `scaleX` (`origin-left`) alih-alih `width`, dan di `useTurnStatus` update React state hanya saat `Math.ceil(next / 1000)` berubah.
  - Stabilkan `snakes`/`ladders` by-value, hapus prop `currentTurn` dari `Board2D`, gunakan CSS `transform: translate3d` + CSS `@keyframes` untuk pion.
  - Ganti `<motion.div>` no-op di `GameCard` dengan `<div>` + transisi CSS, bungkus `GameCard` & `PlayerTablePanel` dengan `React.memo`, memoize `sortedBank`, dan gunakan `useCallback` untuk `onClose`.

---

#### P1-16. Ketiadaan CI/CD, Test Frontend Belum Terhubung, Container `root`, Env Tanpa Fail-Fast, & Header Keamanan Frontend
- **Sumber Lensa:** Production Audit (Lens 6)
- **Lokasi:** Tidak adanya `.github/workflows/`, `frontend/package.json:5-10`, `Dockerfile.all-in-one:28-53`, `Dockerfile:5-20`, `server/src/index.ts:24, 95`, `frontend/next.config.mjs:1-9`, `scripts/start-all-in-one.sh:4-27`
- **Root Cause:**
  1. Tidak ada GitHub Actions CI maupun Playwright E2E. Lima file test di `frontend/src/__tests__/` tidak memiliki script `"test"` maupun runner TS (`tsx`/`vitest`) di `frontend/package.json`.
  2. Kedua Dockerfile berjalan sebagai `root` (`UID 0`) memakai tag unpinned `node:20-alpine`; `Dockerfile` root memakai single-stage `npm install` (menyertakan devDependencies & tanpa `HEALTHCHECK`).
  3. `PORT=abc` menghasilkan `NaN` (bind port acak diam-diam); `CORS_ORIGIN` kosong di prod standalone fallback ke `localhost:3000`; `NEXT_PUBLIC_SERVER_URL` kosong saat build prod hanya menghasilkan `console.warn` di browser.
  4. `frontend/next.config.mjs` tidak menyetel `poweredByHeader: false` maupun security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `CSP`) untuk deployment Vercel.
  5. `scripts/start-all-in-one.sh` tidak mengecek tabrakan `PORT == NEXT_PORT`, mendaftarkan `trap` setelah spawn, dan mematikan Express & Next.js bersamaan.
- **Concrete Fix:** Tambahkan `.github/workflows/ci.yml`, tambahkan `tsx` + `"test"` ke `frontend/package.json`, tambahkan `USER node` + pin digest image + multi-stage `npm ci`, validasi `PORT`/`CORS_ORIGIN`/`NEXT_PUBLIC_SERVER_URL` fail-fast, tambahkan `poweredByHeader: false` & `headers()` di `next.config.mjs`, dan perbaiki urutan drain + guard port di `start-all-in-one.sh`.

---

### P2 — Medium (Debt Struktural, Edge Cases Minor, Aksesibilitas, & Operasional)

| ID | Sumber | Lokasi | Masalah Terverifikasi & Perbaikan Singkat |
| :--- | :--- | :--- | :--- |
| **P2-1** | Security + Correctness | `server/src/socketHandlers.ts:359-390` | **Multi-room ghosting via `room:sync`:** Jika socket sudah di Room A dan mengirim `room:sync` valid ke Room B, `SOCKET_TO_ROOM` ditimpa tanpa keluar dari Room A (`socket.leave(roomA.id)` tidak dipanggil) → menguping broadcast Room A dan meninggalkan ghost di `roomA.players`. **Fix:** Tolak pindah jika `memberRoom.state === 'playing'`, atau jalankan `processPlayerExit` + `socket.leave` pada Room A sebelum rebind. |
| **P2-2** | Security + Correctness | `server/src/rooms.ts:24-29` | **`verifySeatToken` UTF-8 `RangeError`:** Membandingkan `expected.length !== candidate.length` (UTF-16) sebelum `timingSafeEqual(Buffer.from(...))` → token 64 karakter multi-byte UTF-8 melempar `RangeError` dan menggantung ack `room:sync`. **Fix:** Konversi ke `Buffer` dulu, bandingkan `expectedBuf.length !== candidateBuf.length`. |
| **P2-3** | Security | `server/src/socketHandlers.ts:174-188` | **PIN existence oracle di `room:spectate`:** Mengembalikan `'Ruang tidak ditemukan'` vs `'Ruang ini bersifat privat'`, membocorkan keberadaan PIN ruang privat. **Fix:** Samakan pesan error untuk `!room` dan `!room.isPublic`. |
| **P2-4** | Security | `server/src/games/juragan-kota/index.ts:465-496` + `socketHandlers.ts:639-641` | **Bypass AFK timeout via `jk:moveWildcard`:** Aksi gratis (0 budget) ini memancarkan `jkUpdate` yang mereset `instance.lastActionAt`, memungkinkan pemain menunda giliran tanpa batas. **Fix:** Batasi perpindahan wildcard per giliran atau kecualikan `jk:moveWildcard` dari reset `lastActionAt`. |
| **P2-5** | Correctness | `server/src/socketHandlers.ts:248-269, 294-308` | **`room:join`/`room:create` mengeluarkan pemain dari `prevRoom` sebelum validasi target** dan tidak memanggil `broadcastPublicRooms()` saat gagal. **Fix:** Validasi target room sebelum keluar dari `prevRoom`, dan panggil `broadcastPublicRooms()` bila `prevRoom` sempat berubah. |
| **P2-6** | Click-Path + Perf | `SnakesLaddersContainer.tsx:59, 128-137` + `usePawnAnim.ts:56-90` | **`segments` tidak dibersihkan setelah animasi selesai:** Saat `game:state` tiba sebelum `diceResult` pada giliran berikutnya, pion berkedip mundur ke rute lama; pantulan/ular yang berakhir di petak asal dilewati animasinya; timer kunci dadu hardcode `3200ms` karena `onComplete` `NOOP`. **Fix:** Beri nonce per roll + hubungkan `onComplete` untuk membersihkan `segments` dan melepas `animating`. |
| **P2-7** | Click-Path | `SeaBattleContainer.tsx:147-152, 163-184, 249-256` | **Optimistic draft wipe & uncancelled timers:** `confirmPlacement` menghapus `draftShips` sebelum konfirmasi server (hilang bila gagal); timer `shipsPlaced` 3s menghapus banner giliran aktif; timer `fireResult` 2s tidak dibatalkan pada tembakan cepat. **Fix:** Andalkan `myShipsPlaced` untuk clear draft dan gunakan `messageTimerRef` / `shotTimerRef` tunggal. |
| **P2-8** | Click-Path | `HangmanContainer.tsx:139-144, 224` + `MinesweeperContainer.tsx:62-67` | **Jendela stale `isMyTurn`:** Operator `\|\|` antara `currentPlayerId` dan `playerOrder[currentTurn]` membiarkan kontrol terbuka di antara `game:state` dan `turn` (menghasilkan `room:error: 'Bukan giliranmu!'`). **Fix:** Prioritaskan `state.playerOrder[state.currentTurn]` sebagai sumber tunggal bila tersedia. |
| **P2-9** | Click-Path | `frontend/src/app/page.tsx:17-23` + `JoinRoom.tsx:26-28` | **Klik ulang `🔗 Gabung` pada public room yang sama tidak mengisi ulang input PIN** jika user sempat mengedit/menghapusnya (`selectedPin` sama → `useEffect` tidak jalan). **Fix:** Simpan `{ pin, seq }` dengan counter inkremental. |
| **P2-10** | Click-Path + Perf | `frontend/src/app/room/[pin]/page.tsx:139-162` + `useRoom.ts:220-269` | **`runPlayerSync` tanpa guard `mountedRef` / epoch:** Ack `room:sync` yang lambat setelah keluar/unmount dapat menimpa `roomStore` yang sudah dikosongkan, dan `hasHydratedStateRef` tidak diset `true` pada sync pemain. **Fix:** Tambahkan guard `mountedRef`/`leavingRoomRef` dan epoch monotonic di `useRoom`. |
| **P2-11** | Click-Path | `ResponseModal.tsx`, `DiscardModal.tsx`, `HangmanContainer.tsx`, `MinesweeperContainer.tsx` | **Tombol submit satu-kali tanpa in-flight lock:** Double-click pada `Terima`/`Tolak`/`Bayar`/`Buang`/`Mulai` memicu `room:error` palsu. **Fix:** Tambahkan state `submitting` lokal yang direset saat `game:state` berubah atau `room:error` muncul. |
| **P2-12** | Browser QA (A11y) | `frontend/src/app/{page.tsx,room/[pin]/page.tsx}`, `CreateRoom.tsx`, `JoinRoom.tsx`, `ChatBox.tsx`, `PlayerCard.tsx`, `ActionModal.tsx` | **Aksesibilitas & Touch Target:** `0` elemen `<label>` pada form, 12 tombol warna tanpa `aria-label`, tidak ada `<main>` & hierarki heading lompat di `/room/[pin]`, `ActionModal` tidak memindahkan fokus keyboard ke dalam dialog saat dibuka, tombol hapus bot (`PlayerCard.tsx:54`, `w-7 h-7`) & kontrol mobile di bawah `44x44px`, kontras rendah pada tombol disabled pink pucat. **Fix:** Tambahkan `<label>`/`aria-label`, `<main>`, auto-focus di `ActionModal`, perbesar hit area mobile (`min-h-11 min-w-11`), dan naikkan kontras teks. |
| **P2-13** | Perf | `Dice2D.tsx`, `SeaBattleContainer.tsx`, `Grid.tsx`, `MinesweeperGrid.tsx`, `Button.tsx`, `Card.tsx`, `app/page.tsx`, `EmojiReactions.tsx`, `HangmanContainer.tsx` | **Micro-perf & bundle:** `Dice2D` unmount/remount 9 pip via `key={face}` tiap 80ms; `previewGrid` Sea Battle loop 4 tingkat unmemoized + ratusan closure per sel di `Grid`/`MinesweeperGrid`; landing `/` memuat penuh `framer-motion` (~146 kB First Load JS) tanpa `<LazyMotion>` hanya untuk scale/fade; index array dipakai sebagai `key`/offset di `PlayerTablePanel` & `EmojiReactions`. **Fix:** Hapus `key={face}`, memoize grid & delegasikan event, ganti animasi UI sederhana ke CSS + `<LazyMotion>`. |
| **P2-14** | Architecture | `base.ts`, `gameService.ts`, `broadcaster.ts`, `socketHandlers.ts`, `botRunner.ts`, `turnUtils.ts`, `botUtils.ts`, `shared/types.ts` | **Shotgun surgery, pipeline triplikasi, & contract drift:** Registry per-game tersebar di 8 file; pipeline aksi di-copy 3 kali (`socketHandlers`, `processTimeouts`, `botRunner`) dengan drift nyata (misal `finishImmediateMidGameExit` lupa `notifyPublicRoomsChanged()`); `broadcaster.ts:73-74` memutasi store domain; `HangmanView` tidak mencantumkan `word?: string`; `SyncAck` tidak membawa `spectatorCount`; `useGameTurn` duplikat dengan `useTurnStatus`. **Fix:** Pindahkan hook polimorfik ke `BaseGame`, satukan eksekusi aksi di `applyAndDispatchAction`, sinkronkan tipe `shared/types.ts`, dan pensiunkan `useGameTurn`. |
| **P2-15** | Architecture | `rooms.ts:533-543`, `socketHandlers.ts:217`, `sea-battle.ts:82-87`, `frontend/src/types/index.ts:5`, `index.ts` | **Cleanup minor, logging tidak terstruktur, & dead code terkonfirmasi:** `deleteRoom` tidak menghapus `PENDING_EXITS`; logging hanya `console.log`/`error` tanpa struktur JSON dan tanpa `uncaughtException`/`unhandledRejection` handler; **dead code (0 callers):** cabang `\|\| room.state === 'finished'` di `socketHandlers.ts:217`, parameter `playerId` tak terpakai di `sea-battle.ts:82`, re-export `SeaBattleState` di `frontend/src/types/index.ts:5`. **Fix:** Bersihkan `PENDING_EXITS` di `deleteRoom`, tambahkan logger terstruktur + Express error middleware, hapus dead code. |
| **P2-16** | Production | `scripts/start-all-in-one.sh`, `recent_diff.txt`, `README.md`, `docs/DEPLOY*.md`, `CLAUDE.md`, `package.json` | **Hygiene & Parity Repo:** `start-all-in-one.sh` berformat CRLF (`100644`, tanpa `.gitattributes`); file scratch `recent_diff.txt` (682 baris) masih ter-commit; tidak ada `.env.example`; URL prod tidak konsisten (`gameville.vercel.app` vs `game-ville-neon.vercel.app`); tanpa `"engines"` Node di `package.json`; `eslint@8` EOL & `vitest@1` CJS deprecation warning. **Fix:** Konversi LF + `chmod +x` + `.gitattributes`, `git rm recent_diff.txt`, tambah `.env.example`, samakan dokumen, dan pin `"engines"`. |

---

## 3. Lampiran Bukti Per Domain

### A. Bukti Eksekusi Statis & Automated Tests (`verification-before-completion`)

| Target | Perintah | Exit Code | Hasil |
| :--- | :--- | :---: | :--- |
| Server Typecheck | `cd server && npx tsc --noEmit` | `0` | 0 error |
| Server Test Suite | `cd server && npm test` (`vitest run`) | `0` | **20 / 20 test files, 219 / 219 tests PASS** (`3.32s`) |
| Server Build | `cd server && npm run build` | `0` | Sukses (`tsc`) |
| Frontend Typecheck | `cd frontend && npx tsc --noEmit` | `0` | 0 error |
| Frontend Lint | `cd frontend && npm run lint` | `0` | ✔ No ESLint warnings or errors |
| Frontend Prod Build | `cd frontend && npm run build` | `0` | Sukses — `/` `146 kB`, `/room/[pin]` `155 kB` First Load JS |
| Frontend Unit Tests | `node --test frontend/src/__tests__/frontend-core.test.ts` | `1` | Gagal (`ERR_MODULE_NOT_FOUND` — belum ada runner TS / script `"test"` di `frontend/package.json`) |

### B. Ringkasan Live Browser QA (`http://localhost:3000` ↔ `:3001`)
- **Host-verified origin:** `http://localhost:3000` (`blocked_origins: none`).
- **Console errors / HTTP 4xx-5xx:** `0` console error, `0` HTTP 4xx/5xx (1 prefetch RSC aborted wajar saat navigasi).
- **Interaksi:**
  - Invalid join (`000000`): inline error muncul & tombol unlock, tetapi **bocor ke 2 card sekaligus** (`P1-14`).
  - Create room → Lobby → Public toggle → `+ Tambah Bot` → Mulai **Juragan Kota** → klik `ActionModal` → Simpan ke Bank → Akhiri Giliran → Bot merespons penuh: **PASS** (0 console error).
  - Klik `← Keluar`: **FAIL (P0-2)** — halaman membeku permanen di `"Menghubungkan ke ruang..."` dengan 0 elemen interaktif (bukti screenshot host: `final_step_24.png`).
- **Responsivitas 3 Breakpoint** *(visual baseline diff: `INCONCLUSIVE` karena belum ada baseline tersimpan)*:
  - `375x812` & `768x1024`: 0 page overflow pada `/`, Lobby, dan Juragan Kota (`ActionModal` `328x272` muat bersih).
  - `1440x900`: **OVERFLOW / CLIPPED** pada Juragan Kota (`Kirim` rightEdge `1445.78px > 1440px`, terpotong `"Kiri..."` → `P1-13`).

### C. Area Keamanan Terverifikasi Bersih (Anti-Cheat & Input Hygiene)
- **Proyeksi Anti-Cheat (di luar celah takeover P0-1):** `juragan-kota/view.ts` menyembunyikan `deck` & `hand` lawan/penonton; `sea-battle.ts` menghapus `'S'` pada `enemyGrid` dan kedua grid penonton; `minesweeper.ts` menyamarkan bom & angka hingga dibuka/selesai; `hangman.ts` menyembunyikan `word` hingga game berakhir.
- **XSS & Prototype Pollution:** Semua teks user (`nickname`, `text`, `room.name`, `error`) dirender ter-escape oleh React tanpa `dangerouslySetInnerHTML`; penyimpanan memakai `Map` dan allowlist `GAME_TYPES`.
- **Isolasi Write Penonton & Lintas Room:** `game:action` dan `chat:message` selalu mengambil identitas dari `socket.id` via `findByPlayer`, sehingga penonton tidak dapat mengirim aksi game/chat.

### D. Status Regresi terhadap Audit Sebelumnya (`docs/audits/2026-09-11-comprehensive-audit.md`)
- **Sudah Selesai:** Sentralisasi `broadcaster.ts`, `findGameForSocket` kini $O(1)$, `SEAT_TOKENS` server-only (sebelum temuan bug overwrite P0-1), penghapusan dead code `clearGameInstance`, dan 1-click rematch `WS-E`.
- **Masih Terbuka:** Dokumentasi ngrok PC di `CLAUDE.md`, belum ada CI/CD (`.github/`), test frontend belum terpasang di `package.json`, belum ada Playwright E2E, `rateBucketSweeper` masih module-scope, dan `docs/DEPLOYMENT.md` belum sinkron.

### E. Evidence Missing (`production-audit`)
- Build & run live `Dockerfile.all-in-one` (termasuk healthcheck `wget`, aset `/sfx/*.mp3`, dan WebSocket upgrade melalui `createInternalProxyMiddleware` + reverse proxy).
- Verifikasi konfigurasi environment produksi aktual (Vercel / VPS / Cloudflare Tunnel / Caddy) dan scan CVE dependensi (`npm audit`, tidak dijalankan pada mode audit lokal tanpa persetujuan jaringan eksternal).
- Load/soak testing penggunaan RAM untuk batas atas room, bot, dan spectator.

---

## 4. Urutan Perbaikan yang Disarankan (Remediation Waves)

1. **Wave 1 — P0 Security & Game-Breaking Blockers (Prioritas Tertinggi):**
   - `P0-1` (Seat token overwrite & bot hijack guard)
   - `P0-2` (Leave room freeze: urutan `socket.leave`, guard `onPlayerUpdate`, `leavingRoomRef` + navigasi)
   - `P0-3` (`returnToLobby` host guard + sinkronisasi penutupan modal Game Over semua pemain)
   - `P0-4`, `P0-5`, `P0-6` (`TRUST_PROXY` + binding `127.0.0.1`, shutdown keep-alive fix, `/health` upstream probe + readiness barrier, persempit wildcard CORS)
2. **Wave 2 — P1 Correctness, Anti-DoS, & Live UX Bugs:**
   - `P1-1` (`restoreMidGameSeat` broadcast `game:state` + reset `lastActionAt` pada exit/rejoin)
   - `P1-2` (`JuraganKota` konsolidasi set distrik) & `P1-3` (`Minesweeper` `chainActive` on exit)
   - `P1-4`, `P1-5`, `P1-6`, `P1-7` (Spectator cleanup + empty room DoS, `rateLimiter.ts`, throttle broadcast, `safeHandler` ack)
   - `P1-8` (`saveIdentity` pasca-ack), `P1-9` (`sea-battle` validasi sebelum mutasi)
   - `P1-10`, `P1-11`, `P1-12`, `P1-13`, `P1-14` (hidrasi 4 container, `roomMatchesPin`, rematch error/disconnect guard, `ChatBox` `min-w-0`, isolasi error form `/`)
3. **Wave 3 — P1/P2 Performance, Hardening, A11y, CI/CD & Refactor:**
   - `P1-15` (stabilisasi sidebar `ChatBox`, `scaleX` di `TurnStatusBar`, memoize `Board2D`/`GameCard`/`PlayerTablePanel`)
   - `P1-16` (GitHub Actions CI, wire frontend tests, Docker `USER node`, env fail-fast, `next.config.mjs` headers)
   - Item `P2-1` s.d. `P2-16` (multi-room `room:sync`, `verifySeatToken` UTF-8, `room:spectate` oracle, aksesibilitas & touch target, cleanup kontrak/arsitektur & repo hygiene).
