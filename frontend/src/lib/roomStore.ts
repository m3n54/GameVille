'use client';

import type { Room } from '@/types';

interface RoomStoreState {
  room: Room | null;
  myId: string | null;
  isSpectator: boolean;
  spectatorCount: number;
  spectateEndedReason: string | null;
  error: string | null;
  submitting: boolean;
}

// Module-scoped singleton — survives the landing → /room/[pin] route transition
// where useState inside useRoom was getting reset on every fresh mount.
let state: RoomStoreState = {
  room: null,
  myId: null,
  isSpectator: false,
  spectatorCount: 0,
  spectateEndedReason: null,
  error: null,
  submitting: false,
};

const listeners = new Set<() => void>();

export function getRoomStoreState(): RoomStoreState {
  return state;
}

export function setRoomStoreState(
  patch: Partial<RoomStoreState> | ((s: RoomStoreState) => Partial<RoomStoreState>),
): void {
  const next = typeof patch === 'function' ? patch(state) : patch;
  let changed = false;
  for (const key of Object.keys(next) as (keyof RoomStoreState)[]) {
    if (next[key] !== state[key]) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function subscribeRoomStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
