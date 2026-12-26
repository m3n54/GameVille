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

# Build & jalankan di background
docker compose up -d --build

# Verifikasi healthcheck
curl http://localhost:3000/health
# Output: {"status":"ok","rooms":0}
```

Akses aplikasi di `http://<IP_SERVER>:3000`.

### Mengubah Port Publik
```bash
PORT=8080 docker compose up -d
```

### Update Aplikasi
```bash
git pull
docker compose up -d --build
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
4. Mode single-origin otomatis mencocokkan `X-Forwarded-Host` / `Host` dengan `Origin`, sehingga HTTP dan WebSocket langsung bekerja aman tanpa melonggarkan cross-origin CORS.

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
  - `CORS_ORIGIN`: URL Vercel produksi dan preview (dipisahkan koma), misalnya:
    `https://gameville.vercel.app,https://*.vercel.app`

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
| `NEXT_INTERNAL_URL` | *(kosong)* | Bila diset (mis. `http://127.0.0.1:3002`), mengaktifkan proxy fallback ke Next.js & izin CORS single-origin berbasis `Host` |
| `NEXT_PUBLIC_SERVER_URL` | `http://localhost:3001` | Build-time env frontend. Gunakan `same-origin` untuk single-container, atau URL backend penuh untuk Vercel |
| `CORS_ORIGIN` | `http://localhost:3000` | Daftar origin cross-origin yang diizinkan (pisahkan dengan koma; mendukung wildcard `https://*.domain.tld`) |
