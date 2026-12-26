'use client';

import { io, Socket } from 'socket.io-client';
import type { ServerToClientEvents, ClientToServerEvents } from '@/types';

export function resolveServerUrl(envUrl?: string, windowOrigin?: string): string {
  const trimmed = envUrl?.trim();
  if (trimmed === 'same-origin') return windowOrigin ?? '';
  if (trimmed) return trimmed;
  return 'http://localhost:3001';
}

let socket: Socket<ServerToClientEvents, ClientToServerEvents> | null = null;

export function getSocket(): Socket<ServerToClientEvents, ClientToServerEvents> {
  if (!socket) {
    // Deploy F2: on Vercel/prod this env var MUST be set (either explicit URL or 'same-origin').
    // Without it a production build silently dials localhost:3001 — dead sockets.
    if (!process.env.NEXT_PUBLIC_SERVER_URL && process.env.NODE_ENV === 'production') {
      console.warn('[GameVille] NEXT_PUBLIC_SERVER_URL tidak diset — fallback ke http://localhost:3001');
    }
    const serverUrl = resolveServerUrl(
      process.env.NEXT_PUBLIC_SERVER_URL,
      typeof window !== 'undefined' ? window.location.origin : undefined,
    );
    socket = io(serverUrl, {
      autoConnect: false,
      transports: ['websocket', 'polling'],
    });
  }
  return socket;
}

export function connectSocket() {
  const s = getSocket();
  if (!s.connected) s.connect();
  return s;
}
