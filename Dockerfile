# GameVille backend — Hugging Face Spaces (Docker SDK)
# Structure:
#   /app/server   <- server/src + server/package.json (tsconfig rootDir is "..")
#   /app/shared   <- shared/types.ts (imported by server as ../../shared)

# ── Stage 1: Build backend (TypeScript -> JS) ────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server ./
COPY shared /app/shared
RUN npm run build

# ── Stage 2: Minimal production runtime ──────────────────────────────────────
FROM node:20-alpine AS runtime
WORKDIR /app/server
ENV NODE_ENV=production

COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/server/dist ./dist
RUN chown -R node:node /app

USER node

# Hugging Face Spaces injects PORT=7860. The server reads process.env.PORT,
# so it binds there automatically. Default 7860 below is a fallback.
ENV PORT=7860
EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:7860/health || exit 1

CMD ["node", "dist/server/src/index.js"]
