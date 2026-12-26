import { describe, it, expect, afterEach } from 'vitest';
import { SeaBattleEngine, seaBattleSpectatorView } from '../games/sea-battle';
import { MinesweeperEngine } from '../games/minesweeper';
import { HangmanEngine } from '../games/hangman';
import {
  isPerPlayerGame,
  stateForClient,
  stateForSpectator,
  endRoomSpectators,
} from '../gameService';
import { broadcastGameState, type IOServer } from '../broadcaster';
import { createRoom, addBotToRoom, deleteRoom } from '../rooms';
import { addSpectator, getSpectatorCount, spectatorChannel, clearRoomSpectators } from '../spectators';
import type { GameInstance } from '../games/base';
import type { SeaBattlePlayerView, MinesweeperView, HangmanView } from '../types';

const createdRoomIds: string[] = [];

afterEach(() => {
  while (createdRoomIds.length > 0) {
    const id = createdRoomIds.pop();
    if (id) {
      clearRoomSpectators(id);
      deleteRoom(id);
    }
  }
});

describe('Generalized per-player & spectator anti-cheat projections', () => {
  it('identifies per-player games via PER_PLAYER_GAMES registry', () => {
    expect(isPerPlayerGame('sea-battle')).toBe(true);
    expect(isPerPlayerGame('snakes-ladders')).toBe(false);
    expect(isPerPlayerGame('minesweeper')).toBe(false);
    expect(isPerPlayerGame('hangman')).toBe(false);
  });

  it('strips S markers from BOTH Sea Battle grids for spectators while playing and reveals after game over', () => {
    const engine = new SeaBattleEngine();
    let state = engine.createInitialState(['p1', 'p2']);
    state = engine.handleAction(state, 'p1', { type: 'autoPlace' }).newState;
    state = engine.handleAction(state, 'p2', { type: 'autoPlace' }).newState;

    const specPlaying = stateForSpectator('sea-battle', state) as SeaBattlePlayerView;
    expect(specPlaying.myGrid.flat().includes('S')).toBe(false);
    expect(specPlaying.enemyGrid.flat().includes('S')).toBe(false);
    expect(specPlaying.myShips).toEqual([]);
    expect(specPlaying.enemyShipsPlaced).toBe(5);

    state.winner = 'p1';
    state.phase = 'finished';
    const specFinished = seaBattleSpectatorView(state);
    expect(specFinished.myGrid.flat().includes('S')).toBe(true);
    expect(specFinished.enemyGrid.flat().includes('S')).toBe(true);
  });

  it('never leaks Minesweeper bombs or Hangman secret word to spectators', () => {
    const ms = new MinesweeperEngine();
    let msState = ms.createInitialState(['p1', 'p2']);
    msState = ms.handleAction(msState, 'p1', { type: 'config', payload: { difficulty: 'mudah', mode: 'santai' } }).newState;
    msState = ms.handleAction(msState, 'p1', { type: 'reveal', payload: { row: 0, col: 0 } }).newState;
    const msSpec = stateForSpectator('minesweeper', msState) as MinesweeperView & { grid?: unknown };
    expect(msSpec.grid).toBeUndefined();
    expect(JSON.stringify(msSpec)).not.toContain('hasBomb');

    const hm = new HangmanEngine();
    let hmState = hm.createInitialState(['p1', 'p2']);
    hmState = hm.handleAction(hmState, 'p1', { type: 'config', payload: { language: 'id' } }).newState;
    const hmSpec = stateForSpectator('hangman', hmState) as HangmanView & { word?: string };
    expect(hmSpec.word).toBeUndefined();
  });

  it('broadcastGameState routes per-player views to human seats, skips bots, and emits stripped state to spectator channel', () => {
    const room = createRoom({ name: 'SB Spec', nickname: 'Host', color: '#FF6B6B', emoji: '🦊' }, 'human-1');
    createdRoomIds.push(room.id);
    const botRes = addBotToRoom('human-1');
    expect(botRes.ok).toBe(true);
    if (!botRes.ok) return;

    const engine = new SeaBattleEngine();
    let state = engine.createInitialState(['human-1', botRes.bot.id]);
    state = engine.handleAction(state, 'human-1', { type: 'autoPlace' }).newState;
    state = engine.handleAction(state, botRes.bot.id, { type: 'autoPlace' }).newState;

    const inst: GameInstance = {
      roomId: room.id,
      gameType: 'sea-battle',
      state,
      playerOrder: ['human-1', botRes.bot.id],
      lastActionAt: Date.now(),
    };

    const emitted: { target: string; event: string; payload: unknown }[] = [];
    const mockIo = {
      to(target: string) {
        return {
          emit(event: string, payload: unknown) {
            emitted.push({ target, event, payload });
          },
        };
      },
    } as unknown as IOServer;

    broadcastGameState(mockIo, inst, stateForClient, {
      isPerPlayer: isPerPlayerGame('sea-battle'),
      projectSpectatorState: stateForSpectator,
    });

    const humanMsg = emitted.find((e) => e.target === 'human-1' && e.event === 'game:state');
    const botMsg = emitted.find((e) => e.target === botRes.bot.id);
    const specMsg = emitted.find((e) => e.target === spectatorChannel(room.id) && e.event === 'game:state');

    expect(botMsg).toBeUndefined();
    expect(humanMsg).toBeDefined();
    expect((humanMsg?.payload as SeaBattlePlayerView).myGrid.flat().includes('S')).toBe(true);
    expect((humanMsg?.payload as SeaBattlePlayerView).enemyGrid.flat().includes('S')).toBe(false);

    expect(specMsg).toBeDefined();
    const specView = specMsg?.payload as SeaBattlePlayerView;
    expect(specView.myGrid.flat().includes('S')).toBe(false);
    expect(specView.enemyGrid.flat().includes('S')).toBe(false);
    expect(specView.myShips).toEqual([]);
  });

  it('endRoomSpectators broadcasts spectate:ended, leaves spectator sockets, and clears store', () => {
    const roomId = 'room-end-spec';
    addSpectator(roomId, 'spec-1');
    addSpectator(roomId, 'spec-2');
    expect(getSpectatorCount(roomId)).toBe(2);

    const emitted: { target: string; event: string; payload: unknown }[] = [];
    const left: { sid: string; channel: string }[] = [];
    const socketMap = new Map([
      ['spec-1', { leave: (ch: string) => left.push({ sid: 'spec-1', channel: ch }) }],
      ['spec-2', { leave: (ch: string) => left.push({ sid: 'spec-2', channel: ch }) }],
    ]);
    const mockIo = {
      to(target: string) {
        return {
          emit(event: string, payload: unknown) {
            emitted.push({ target, event, payload });
          },
        };
      },
      sockets: { sockets: socketMap },
    } as unknown as IOServer;

    endRoomSpectators(mockIo, roomId, 'Ruang telah ditutup');

    expect(getSpectatorCount(roomId)).toBe(0);
    expect(emitted).toEqual([
      { target: spectatorChannel(roomId), event: 'spectate:ended', payload: { reason: 'Ruang telah ditutup' } },
      { target: roomId, event: 'spectator:count', payload: 0 },
    ]);
    expect(left).toEqual([
      { sid: 'spec-1', channel: spectatorChannel(roomId) },
      { sid: 'spec-2', channel: spectatorChannel(roomId) },
    ]);
  });
});
