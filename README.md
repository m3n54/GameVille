# 🎮 GameVille — Multiplayer Web Game Platform

Platform multiplayer web game realtime buat main bareng teman (dengan dukungan AI bot, ruang publik, & mode penonton)! 🐍💀⚓💣🏙️

## Games

| Game | Pemain | Deskripsi |
|------|--------|-----------|
| 🐍 **Snakes & Ladders** | 2–4 | Papan 2D SVG interaktif, dadu animasi, ular & tangga acak per ronde |
| 💀 **Hangman** | 2–4 | Tebak kata bareng-bareng dalam mode co-op (Bahasa Indonesia & English) |
| ⚓ **Sea Battle** | 2 | Perang kapal di grid 10×10, penempatan manual/otomatis dengan proteksi anti-cheat |
| 💣 **Minesweeper Co-op** | 2–4 | Buka sel ranjau bersama dalam mode Santai atau Tantangan (4 tingkat kesulitan) |
| 🏙️ **Juragan Kota** | 2–4 | Permainan kartu properti Nusantara 80 kartu — bangun distrik, kumpulkan bank, & mainkan kartu aksi |

## Tech Stack

- **Frontend:** Next.js 14 (App Router), React 18, TypeScript, Tailwind CSS, Framer Motion, Socket.IO Client
- **Backend:** Node.js 20, Express, Socket.IO, TypeScript
- **Deployment:** Single-Container All-in-One Docker (`Dockerfile.all-in-one` + `docker-compose.yml`, recommended)

## Development

```bash
# Server
cd server
npm install
npm run dev    # → http://localhost:3001

# Frontend (terminal lain)
cd frontend
npm install
npm run dev    # → http://localhost:3000
```

Lihat [`.env.example`](.env.example) untuk daftar lengkap variabel lingkungan server, frontend, dan Docker.

## Deployment

- **Direkomendasikan (Single-Container Docker All-in-One):** Lihat [docs/DEPLOY.md](docs/DEPLOY.md) untuk panduan deploy satu container (VPS, Oracle Cloud Always Free ARM64, homelab + Cloudflare Tunnel, atau Caddy).
- **Split Deploy (Legacy Vercel + Render / HF Spaces):** Lihat [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Structure

```
frontend/   → Next.js 14 App Router (UI, lobby, & 2D game boards)
server/     → Express + Socket.IO (authoritative rooms, bots, & game engines)
shared/     → Shared TypeScript types & socket event contracts
scripts/    → All-in-one container entrypoint scripts
docs/       → Deployment guides, audits, & design specs
```
