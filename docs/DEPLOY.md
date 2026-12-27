# Panduan Deploy GameVille

GameVille mendukung dua mode deployment produksi:

1. **Single-Container All-in-One (Direkomendasikan)** — Frontend (Next.js standalone) dan Backend (Express + Socket.IO) berjalan dalam **satu container Docker** di satu origin (`Dockerfile.all-in-one` + `docker-compose.yml`). Cocok untuk VPS murah, Oracle Cloud Always Free (ARM64), maupun homelab + Cloudflare Tunnel.
2. **Terpisah / Legacy (Vercel + Hugging Face Spaces)** — tetap didukung penuh tanpa mengubah `Dockerfile` root.

---

## Opsi 1: Single-Container Docker Compose (VPS / Oracle ARM / Homelab)

### Cara Kerja
Di dalam container:
- **Next.js standalone** berjalan di loopback internal `127.0.0.1:3002`.
- **Express + Socket.IO** berjalan di port publik `3000` dengan `NEXT_INTERNAL_URL=http://127.0.0.1:3002`.
- Semua route `/health`, `/api/*`, dan `/socket.io/*` ditangani langsung oleh Express/Socket.IO; seluruh route halaman & aset UI lainnya diteruskan secara transparan ke Next.js.
- Frontend di-build dengan `NEXT_PUBLIC_SERVER_URL=same-origin`, sehingga browser otomatis terhubung ke domain/IP yang sama tanpa konfigurasi CORS tambahan.

### Prasyarat
- Docker Engine & Docker Compose v2 (`docker compose version`)

### Langkah Deploy
```bash
git clone <URL_REPO_GAMEVILLE> gameville
cd gameville

# Build & jalankan dengan tag versi (memudahkan rollback)
IMAGE_TAG=$(git rev-parse --short HEAD) docker compose up -d --build

# Verifikasi healthcheck (memverifikasi Express + Next.js upstream)
curl http://127.0.0.1:3000/health
# Output: {"status":"ok","rooms":0,"upstream":"ok"}
```

> **Binding Port Aman:** Default `docker-compose.yml` mengikat port ke `127.0.0.1:3000` agar hanya bisa diakses oleh reverse proxy lokal (Caddy / Cloudflare Tunnel). Jika ingin diakses langsung via IP LAN/VPS tanpa proxy, jalankan dengan `BIND_ADDR=0.0.0.0 docker compose up -d`.

### Mengubah Port Publik
```bash
PORT=8080 docker compose up -d
```

### Update & Rollback Aplikasi

> **Catatan State In-Memory:** Seluruh state ruang, pemain, dan permainan disimpan di RAM proses Node. Sebelum deploy ulang, periksa `curl http://127.0.0.1:3000/health` untuk memastikan `rooms: 0` (atau informasikan jeda singkat ke pemain karena restart mereset ruang aktif).

```bash
# 1. Catat tag image berjalan sebelum update
docker inspect --format='{{.Config.Image}}' gameville

# 2. Pull & build tag baru
git pull
IMAGE_TAG=$(git rev-parse --short HEAD) docker compose up -d --build

# 3. Verifikasi health
curl -f http://127.0.0.1:3000/health

# 4. Rollback cepat ke tag sebelumnya bila rilis bermasalah (tanpa rebuild)
IMAGE_TAG=<TAG_SEBELUMNYA> docker compose up -d --no-build
```

### Catatan Oracle Cloud Always Free (ARM64)
- Base image `node:20-alpine` sudah mendukung arsitektur `linux/arm64` dan `linux/amd64` secara native, sehingga `docker compose up -d --build` berjalan langsung di instance Ampere A1 ARM.
- Jika diakses langsung tanpa tunnel, buka port `3000` (atau `80`/`443` bila memakai reverse proxy) pada **VCN Security List** dan firewall OS (`iptables` / `ufw`).

---

## Ekspos HTTPS Gratis via Cloudflare Tunnel (Homelab / Tanpa Buka Port)

Karena seluruh aplikasi (UI + API + WebSocket Socket.IO) berada di satu port `3000`, Cloudflare Tunnel dapat langsung mengarahkan trafik HTTPS ke `http://localhost:3000`.

### Uji Coba Cepat (Quick Tunnel)
```bash
cloudflared tunnel --url http://localhost:3000
```

### Produksi dengan Domain Sendiri (Named Tunnel)
1. Buat tunnel di dashboard **Cloudflare Zero Trust → Networks → Tunnels**.
2. Jalankan konektor `cloudflared` di server yang sama.
3. Tambahkan **Public Hostname** (mis. `play.domainkamu.com`) dengan Service `HTTP` → `localhost:3000`.
4. Jalankan container dengan `TRUST_PROXY=true` (dan tetap pakai default `BIND_ADDR=127.0.0.1`) agar mode single-origin mempercayai `X-Forwarded-Host` / `X-Forwarded-Proto` dari tunnel secara aman tanpa membuka akses langsung ke port `3000`.

---

## Reverse Proxy Opsional (Caddy)

Jika memakai domain sendiri langsung di VPS (tanpa Cloudflare Tunnel), Caddy memberikan HTTPS otomatis dan dukungan WebSocket bawaan:

```caddyfile
play.domainkamu.com {
    reverse_proxy 127.0.0.1:3000
}
```

> **Catatan Keamanan Reverse Proxy:** Pastikan reverse proxy (Nginx, Traefik, HAProxy, dll.) **menimpa (*overwrite*)** header `X-Forwarded-Host` dan `X-Forwarded-Proto` dari klien (bukan menambahkannya/*append*), agar validasi single-origin tidak dapat dipalsukan oleh klien eksternal. Caddy dan Cloudflare Tunnel melakukan overwrite ini secara default; pada Nginx gunakan `proxy_set_header X-Forwarded-Host $host;` dan `proxy_set_header X-Forwarded-Proto $scheme;`.

---

## Opsi 2: Vercel (Frontend) + Hugging Face Spaces (Backend)

Mode terpisah yang sudah ada tetap berfungsi penuh (file `Dockerfile` di root tidak diubah):

### 1. Backend di Hugging Face Spaces (Docker SDK)
- HF Spaces menggunakan `Dockerfile` root (`PORT=7860`, tanpa `NEXT_INTERNAL_URL`).
- Set environment variable di Space Settings:
  - `CORS_ORIGIN`: URL Vercel produksi dan preview khusus proyek (dipisahkan koma), misalnya:
    `https://game-ville-neon.vercel.app,https://game-ville-neon-*.vercel.app`

### 2. Frontend di Vercel
- Set **Root Directory** ke `frontend`.
- Set environment variable:
  - `NEXT_PUBLIC_SERVER_URL`: URL Space backend, misalnya `https://<nama-space>.hf.space`

---

## Referensi Environment Variables

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `PORT` | `3001` (standalone) / `3000` (all-in-one) / `7860` (HF Spaces) | Port HTTP + Socket.IO yang diekspos server |
| `NEXT_PORT` | `3002` | Port loopback internal Next.js di mode all-in-one |
| `NEXT_INTERNAL_URL` | *(kosong)* | Bila diset (mis. `http://127.0.0.1:3002`), mengaktifkan proxy fallback ke Next.js, probe upstream di `/health`, & izin CORS single-origin berbasis `Host` |
| `TRUST_PROXY` | `false` | Set `true` **hanya** jika berjalan di belakang reverse proxy tepercaya (Caddy / Cloudflare Tunnel / Nginx) yang menimpa header `X-Forwarded-Host`/`X-Forwarded-Proto` |
| `BIND_ADDR` | `127.0.0.1` | Alamat bind host di `docker-compose.yml` (`0.0.0.0` hanya jika tanpa proxy lokal) |
| `IMAGE_TAG` | `latest` | Tag image Docker di `docker-compose.yml` untuk rilis bertag & rollback cepat |
| `NEXT_PUBLIC_SERVER_URL` | `http://localhost:3001` | Build-time env frontend. Gunakan `same-origin` untuk single-container, atau URL backend penuh untuk Vercel |
| `CORS_ORIGIN` | `http://localhost:3000` | Daftar origin cross-origin yang diizinkan (pisahkan dengan koma; mendukung single-label wildcard seperti `https://game-ville-neon-*.vercel.app`) |
