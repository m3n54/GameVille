import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { io as Client, type Socket as ClientSocket } from 'socket.io-client';
import type { IOServer } from '../broadcaster';
import { registerSocketHandlers } from '../socketHandlers';
import { deleteRoom, getRoom } from '../rooms';
import { clearRoomSpectators } from '../spectators';
import {
  GAMES,
  isPerPlayerGame,
  computeNextTurnId,
  isTurnTimeoutActive,
  renameEnginePlayerId,
  stateForClient,
  stateForSpectator,
} from '../gameService';
import {
  setBotDelayProvider,
  resetBotDelayProvider,
  cancelAllBotTurns,
  fallbackActionFor,
} from '../bots/botRunner';
import { getBotStrategy } from '../bots';
import { juraganKotaBot } from '../bots/strategies/juraganKotaBot';
import type { GameInstance } from '../games/base';
import type { JuraganKotaState } from '../games/juragan-kota';
import type {
  JuraganCard,
  JuraganKotaView,
  RoomAck,
  SpectateAck,
} from '../../../shared/types';

function makeCard(
  id: string,
  type: JuraganCard['type'],
  value: number,
  colors?: JuraganCard['colors'],
  name?: string,
): JuraganCard {
  return {
    id,
    type,
    name: name ?? id,
    value,
    ...(colors ? { colors } : {}),
  };
}

function makeView(overrides: Partial<JuraganKotaView> = {}): JuraganKotaView {
  return {
    players: [
      {
        id: 'human-1',
        handCount: 5,
        bank: [makeCard('h-m5', 'money', 5, undefined, '5M')],
        properties: [],
      },
      {
        id: 'bot:1',
        hand: [],
        handCount: 0,
        bank: [],
        properties: [],
      },
    ],
    deckCount: 40,
    discardCount: 2,
    discardTop: null,
    currentTurn: 1,
    cardsPlayed: 0,
    phase: 'play',
    rentMultiplier: 1,
    pendingAction: null,
    winner: null,
    lastLog: '',
    ...overrides,
  };
}

describe('juraganKotaBot pure strategy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns null when game is finished or not bot turn / responder', () => {
    const won = makeView({ winner: 'human-1', phase: 'finished' });
    expect(juraganKotaBot.decideAction(won, 'bot:1')).toBeNull();

    const notMyTurn = makeView({ currentTurn: 0, phase: 'play' });
    expect(juraganKotaBot.decideAction(notMyTurn, 'bot:1')).toBeNull();

    const otherResponder = makeView({
      phase: 'actionPending',
      pendingAction: {
        kind: 'pay',
        sourcePlayerId: 'bot:1',
        targetPlayerIds: ['human-1'],
        respondedPlayerIds: [],
        cardName: 'Tagih Utang',
        amount: 5,
        tolakChain: null,
      },
    });
    expect(juraganKotaBot.decideAction(otherResponder, 'bot:1')).toBeNull();
  });

  it('prioritizes playing property cards and wildcards to the best district', () => {
    const prop = makeCard('p-kopi-1', 'property', 1, ['kopi'], 'Kedai Kopi');
    const wild = makeCard('w-kp', 'wildcard', 1, ['kopi', 'pasar'], 'Distrik Ganda: Kopi/Pasar');
    const money = makeCard('m-2', 'money', 2, undefined, '2M');

    const view1 = makeView();
    view1.players[1]!.hand = [money, wild, prop];
    view1.players[1]!.handCount = 3;
    expect(juraganKotaBot.decideAction(view1, 'bot:1')).toEqual({
      type: 'jk:playProperty',
      payload: { cardId: 'p-kopi-1', color: 'kopi' },
    });

    // With property already on table, wildcard chooses 'kopi' to complete the 2-card set
    const view2 = makeView();
    view2.players[1]!.properties = [{ color: 'kopi', cards: [prop] }];
    view2.players[1]!.hand = [money, wild];
    view2.players[1]!.handCount = 2;
    expect(juraganKotaBot.decideAction(view2, 'bot:1')).toEqual({
      type: 'jk:playProperty',
      payload: { cardId: 'w-kp', color: 'kopi' },
    });
  });

  it('plays draw2 before rent or money banking', () => {
    const draw2 = makeCard('d2', 'draw2', 1, undefined, 'Ambil 2 Kartu');
    const money = makeCard('m-3', 'money', 3, undefined, '3M');
    const view = makeView();
    view.players[1]!.hand = [money, draw2];
    view.players[1]!.handCount = 2;

    expect(juraganKotaBot.decideAction(view, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'd2' },
    });
  });

  it('combos doubleRent before rentDual when cardsPlayed <= 1 and then plays rentDual', () => {
    const dbl = makeCard('dbl-1', 'doubleRent', 1, undefined, 'Sewa Ganda');
    const rent = makeCard('rent-kp', 'rentDual', 1, ['kopi', 'pasar'], 'Sewa Kopi/Pasar');
    const kopiProp = makeCard('p-kopi-1', 'property', 1, ['kopi'], 'Kedai Kopi');

    const view = makeView({ cardsPlayed: 0 });
    view.players[1]!.properties = [{ color: 'kopi', cards: [kopiProp] }];
    view.players[1]!.hand = [rent, dbl];
    view.players[1]!.handCount = 2;

    expect(juraganKotaBot.decideAction(view, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'dbl-1' },
    });

    // Next step: rentMultiplier is 2, doubleRent gone -> plays rentDual on 'kopi'
    const viewAfter = makeView({ cardsPlayed: 1, rentMultiplier: 2 });
    viewAfter.players[1]!.properties = [{ color: 'kopi', cards: [kopiProp] }];
    viewAfter.players[1]!.hand = [rent];
    viewAfter.players[1]!.handCount = 1;

    expect(juraganKotaBot.decideAction(viewAfter, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'rent-kp', color: 'kopi' },
    });
  });

  it('plays ambilAlih on opponent complete set and sita on opponent incomplete property', () => {
    const ambil = makeCard('aa-1', 'ambilAlih', 5, undefined, 'Ambil Alih');
    const sita = makeCard('sita-1', 'sita', 3, undefined, 'Sita Aset');
    const k1 = makeCard('k1', 'property', 1, ['kopi']);
    const k2 = makeCard('k2', 'property', 1, ['kopi']);
    const p1 = makeCard('p1', 'property', 3, ['wisata']);

    const view = makeView();
    view.players[0]!.properties = [
      { color: 'kopi', cards: [k1, k2] }, // complete
      { color: 'wisata', cards: [p1] }, // incomplete
    ];
    view.players[1]!.hand = [sita, ambil];
    view.players[1]!.handCount = 2;

    expect(juraganKotaBot.decideAction(view, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'aa-1', targetPlayerId: 'human-1', targetColor: 'kopi' },
    });

    view.players[1]!.hand = [sita];
    view.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(view, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'sita-1', targetPlayerId: 'human-1', targetCardId: 'p1' },
    });
  });

  it('plays rentWild, tukar, tagih, and traktir with smart target selection', () => {
    const rw = makeCard('rw-1', 'rentWild', 3, ['kopi', 'pasar', 'hiburan', 'kuliner', 'pelabuhan', 'wisata', 'teknologi', 'bisnis']);
    const tukar = makeCard('tk-1', 'tukar', 3);
    const tagih = makeCard('tg-1', 'tagih', 3);
    const traktir = makeCard('tr-1', 'traktir', 2);

    // rentWild targets richest opponent
    const viewRw = makeView();
    viewRw.players.push({
      id: 'human-2',
      handCount: 4,
      bank: [makeCard('h2-m10', 'money', 10)],
      properties: [],
    });
    viewRw.players[1]!.properties = [{ color: 'bisnis', cards: [makeCard('b1', 'property', 4, ['bisnis'])] }];
    viewRw.players[1]!.hand = [rw];
    viewRw.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(viewRw, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'rw-1', color: 'bisnis', targetPlayerId: 'human-2' },
    });

    // tukar swaps low incomplete kopi (1M) for opponent's high incomplete bisnis (4M)
    const viewTukar = makeView();
    viewTukar.players[0]!.properties = [{ color: 'bisnis', cards: [makeCard('opp-b1', 'property', 4, ['bisnis'])] }];
    viewTukar.players[1]!.properties = [{ color: 'kopi', cards: [makeCard('my-k1', 'property', 1, ['kopi'])] }];
    viewTukar.players[1]!.hand = [tukar];
    viewTukar.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(viewTukar, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'tk-1', targetPlayerId: 'human-1', myCardId: 'my-k1', targetCardId: 'opp-b1' },
    });

    // tagih targets richest opponent with assets; if opponent has 0 assets, banks it instead
    const viewTagih = makeView();
    viewTagih.players[1]!.hand = [tagih, traktir];
    viewTagih.players[1]!.handCount = 2;
    expect(juraganKotaBot.decideAction(viewTagih, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'tg-1', targetPlayerId: 'human-1' },
    });

    viewTagih.players[1]!.hand = [traktir];
    viewTagih.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(viewTagih, 'bot:1')).toEqual({
      type: 'jk:playAction',
      payload: { cardId: 'tr-1' },
    });

    viewTagih.players[0]!.bank = [];
    viewTagih.players[1]!.hand = [tagih];
    viewTagih.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(viewTagih, 'bot:1')).toEqual({
      type: 'jk:playBank',
      payload: { cardId: 'tg-1' },
    });
  });

  it('banks money cards and ends turn when only defensive tolak remains', () => {
    const m1 = makeCard('m-1', 'money', 1, undefined, '1M');
    const m4 = makeCard('m-4', 'money', 4, undefined, '4M');
    const tolak = makeCard('t-1', 'tolak', 4, undefined, 'Tolak Mentah!');

    const view = makeView();
    view.players[1]!.hand = [m1, tolak, m4];
    view.players[1]!.handCount = 3;
    expect(juraganKotaBot.decideAction(view, 'bot:1')).toEqual({
      type: 'jk:playBank',
      payload: { cardId: 'm-4' },
    });

    view.players[1]!.hand = [tolak];
    view.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(view, 'bot:1')).toEqual({
      type: 'jk:endTurn',
    });
  });

  it('discards lowest-weight cards in discard phase while preserving rainbow wildcard over 1M money', () => {
    const rainbow = makeCard('w-rainbow', 'wildcard', 0, ['kopi', 'pasar', 'hiburan', 'kuliner', 'pelabuhan', 'wisata', 'teknologi', 'bisnis']);
    const m1a = makeCard('m-1a', 'money', 1);
    const m1b = makeCard('m-1b', 'money', 1);
    const tolak = makeCard('t-1', 'tolak', 4);
    const prop1 = makeCard('p-1', 'property', 4, ['bisnis']);
    const prop2 = makeCard('p-2', 'property', 4, ['teknologi']);
    const m5 = makeCard('m-5', 'money', 5);
    const m10 = makeCard('m-10', 'money', 10);
    const draw2 = makeCard('d2', 'draw2', 1);

    const view = makeView({ phase: 'discard' });
    view.players[1]!.hand = [rainbow, m1a, tolak, prop1, prop2, m5, m10, draw2, m1b];
    view.players[1]!.handCount = 9;

    const action = juraganKotaBot.decideAction(view, 'bot:1');
    expect(action?.type).toBe('jk:discard');
    if (action?.type !== 'jk:discard') return;
    expect(action.payload.cardIds).toHaveLength(2);
    expect(action.payload.cardIds).toContain('m-1a');
    expect(action.payload.cardIds).toContain('m-1b');
    expect(action.payload.cardIds).not.toContain('w-rainbow');
  });

  it('pays bank-first on actionPending pay and uses tolak on heavy pay / ambilAlih', () => {
    const bank2 = makeCard('b-2', 'money', 2);
    const bank3 = makeCard('b-3', 'money', 3);
    const incProp = makeCard('p-inc', 'property', 3, ['wisata']);
    const tolak = makeCard('t-1', 'tolak', 4);

    // Small rent (2M): pays from bank even if holding tolak
    const paySmall = makeView({
      currentTurn: 0,
      phase: 'actionPending',
      pendingAction: {
        kind: 'pay',
        sourcePlayerId: 'human-1',
        targetPlayerIds: ['bot:1'],
        respondedPlayerIds: [],
        cardName: 'Traktir Semua',
        amount: 2,
        tolakChain: null,
      },
    });
    paySmall.players[1]!.bank = [bank2, bank3];
    paySmall.players[1]!.properties = [{ color: 'wisata', cards: [incProp] }];
    paySmall.players[1]!.hand = [tolak];
    paySmall.players[1]!.handCount = 1;

    expect(juraganKotaBot.decideAction(paySmall, 'bot:1')).toEqual({
      type: 'jk:respondPay',
      payload: { cardIds: ['b-2'] },
    });

    // Heavy pay (5M) with tolak and Math.random() < 0.6 -> uses jk:respondTolak
    vi.spyOn(Math, 'random').mockReturnValue(0.2);
    const payHeavy = makeView({
      currentTurn: 0,
      phase: 'actionPending',
      pendingAction: {
        kind: 'pay',
        sourcePlayerId: 'human-1',
        targetPlayerIds: ['bot:1'],
        respondedPlayerIds: [],
        cardName: 'Tagih Utang',
        amount: 5,
        tolakChain: null,
      },
    });
    payHeavy.players[1]!.bank = [bank2, bank3];
    payHeavy.players[1]!.hand = [tolak];
    payHeavy.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(payHeavy, 'bot:1')).toEqual({ type: 'jk:respondTolak' });

    // ambilAlih -> always jk:respondTolak when holding tolak, else jk:respondAccept
    const ambilPending = makeView({
      currentTurn: 0,
      phase: 'actionPending',
      pendingAction: {
        kind: 'ambilAlih',
        sourcePlayerId: 'human-1',
        targetPlayerIds: ['bot:1'],
        respondedPlayerIds: [],
        cardName: 'Ambil Alih',
        targetColor: 'kopi',
        tolakChain: null,
      },
    });
    ambilPending.players[1]!.hand = [tolak];
    ambilPending.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(ambilPending, 'bot:1')).toEqual({ type: 'jk:respondTolak' });

    ambilPending.players[1]!.hand = [];
    ambilPending.players[1]!.handCount = 0;
    expect(juraganKotaBot.decideAction(ambilPending, 'bot:1')).toEqual({ type: 'jk:respondAccept' });

    // Broke bot pays [] instead of wasting Tolak Mentah! on 5M pay
    payHeavy.players[1]!.bank = [];
    payHeavy.players[1]!.properties = [];
    expect(juraganKotaBot.decideAction(payHeavy, 'bot:1')).toEqual({
      type: 'jk:respondPay',
      payload: { cardIds: [] },
    });

    // sita defense uses tolak when roll < 0.75, accepts when roll >= 0.75
    const sitaPending = makeView({
      currentTurn: 0,
      phase: 'actionPending',
      pendingAction: {
        kind: 'sita',
        sourcePlayerId: 'human-1',
        targetPlayerIds: ['bot:1'],
        respondedPlayerIds: [],
        cardName: 'Sita Aset',
        targetCardId: 'p-inc',
        tolakChain: null,
      },
    });
    sitaPending.players[1]!.hand = [tolak];
    sitaPending.players[1]!.handCount = 1;
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    expect(juraganKotaBot.decideAction(sitaPending, 'bot:1')).toEqual({ type: 'jk:respondTolak' });
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    expect(juraganKotaBot.decideAction(sitaPending, 'bot:1')).toEqual({ type: 'jk:respondAccept' });
  });

  it('handles tolakChain counter vs accept appropriately', () => {
    const tolak = makeCard('t-1', 'tolak', 4);

    // Bot played ambilAlih, human played Tolak (depth 1, responder is bot) -> bot counters with Tolak!
    const chainAmbil = makeView({
      currentTurn: 1,
      phase: 'actionPending',
      pendingAction: {
        kind: 'ambilAlih',
        sourcePlayerId: 'bot:1',
        targetPlayerIds: ['human-1'],
        respondedPlayerIds: [],
        cardName: 'Ambil Alih',
        targetColor: 'kopi',
        tolakChain: {
          initiatorTargetId: 'human-1',
          responderId: 'bot:1',
          depth: 1,
        },
      },
    });
    chainAmbil.players[1]!.hand = [tolak];
    chainAmbil.players[1]!.handCount = 1;
    expect(juraganKotaBot.decideAction(chainAmbil, 'bot:1')).toEqual({ type: 'jk:respondTolak' });

    // Without tolak, bot accepts
    chainAmbil.players[1]!.hand = [];
    chainAmbil.players[1]!.handCount = 0;
    expect(juraganKotaBot.decideAction(chainAmbil, 'bot:1')).toEqual({ type: 'jk:respondAccept' });
  });
});

describe('Juragan Kota server wiring helpers', () => {
  it('registers per-player anti-cheat, bot strategy, fallback, timeout, computeNextTurnId, and renameEnginePlayerId', () => {
    expect(isPerPlayerGame('juragan-kota')).toBe(true);
    expect(getBotStrategy('juragan-kota')).toBe(juraganKotaBot);

    const state: JuraganKotaState = {
      players: [
        { id: 'old-h1', hand: [makeCard('m1', 'money', 1)], bank: [], properties: [] },
        { id: 'bot:1', hand: [makeCard('m2', 'money', 2)], bank: [], properties: [] },
      ],
      deck: [],
      discardPile: [],
      currentTurn: 0,
      cardsPlayed: 1,
      phase: 'actionPending',
      rentMultiplier: 1,
      pendingAction: {
        kind: 'pay',
        sourcePlayerId: 'old-h1',
        targetPlayerIds: ['bot:1'],
        respondedPlayerIds: [],
        cardName: 'Tagih Utang',
        amount: 5,
        tolakChain: {
          initiatorTargetId: 'bot:1',
          responderId: 'old-h1',
          depth: 1,
        },
      },
      winner: null,
      lastLog: '',
    };

    const inst: GameInstance = {
      roomId: 'r-jk',
      gameType: 'juragan-kota',
      state,
      playerOrder: ['old-h1', 'bot:1'],
      lastActionAt: Date.now(),
    };

    expect(fallbackActionFor(inst)).toEqual({ type: 'pass' });
    expect(isTurnTimeoutActive(inst)).toBe(true);
    expect(computeNextTurnId(inst)).toBe('old-h1');

    // Rename player across players & pendingAction/tolakChain
    renameEnginePlayerId('juragan-kota', state, 'old-h1', 'new-h1');
    expect(state.players[0]!.id).toBe('new-h1');
    expect(state.pendingAction?.sourcePlayerId).toBe('new-h1');
    expect(state.pendingAction?.tolakChain?.responderId).toBe('new-h1');
    expect(computeNextTurnId(inst)).toBe('new-h1');

    // Projections never leak deck or opponent hand
    const clientView = stateForClient('juragan-kota', state, 'new-h1') as JuraganKotaView & { deck?: unknown };
    expect(clientView.deck).toBeUndefined();
    expect(clientView.players.find((p) => p.id === 'new-h1')?.hand).toHaveLength(1);
    expect(clientView.players.find((p) => p.id === 'bot:1')?.hand).toBeUndefined();

    const specView = stateForSpectator('juragan-kota', state) as JuraganKotaView & { deck?: unknown };
    expect(specView.deck).toBeUndefined();
    expect(specView.players.every((p) => p.hand === undefined)).toBe(true);
  });
});

describe('Juragan Kota Socket.IO E2E with reactive BotRunner & live Spectator', () => {
  let httpServer: ReturnType<typeof createServer>;
  let io: IOServer;
  let port = 0;
  const clients: ClientSocket[] = [];
  const createdRoomIds: string[] = [];

  function connect(): ClientSocket {
    const c = Client(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
    clients.push(c);
    return c;
  }

  function waitForConnect(c: ClientSocket): Promise<void> {
    return new Promise((resolve) => c.on('connect', resolve));
  }

  function emitAck<T>(c: ClientSocket, event: string, ...args: unknown[]): Promise<T> {
    return new Promise((resolve) => {
      c.emit(event, ...args, (res: T) => resolve(res));
    });
  }

  function waitForCondition(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (predicate()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          reject(new Error('Condition timed out'));
        }
      }, 15);
    });
  }

  beforeAll(async () => {
    setBotDelayProvider(() => 0);
    httpServer = createServer();
    io = new Server(httpServer);
    registerSocketHandlers(io);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterEach(() => {
    cancelAllBotTurns();
    for (const c of clients.splice(0)) c.disconnect();
    for (const id of createdRoomIds.splice(0)) {
      GAMES.delete(id);
      clearRoomSpectators(id);
      deleteRoom(id);
    }
  });

  afterAll(async () => {
    resetBotDelayProvider();
    await new Promise<void>((resolve) => io.close(() => resolve()));
  });

  it('auto-responds to human tagih, plays full bot turn back to human, and hides all hands from public spectator', async () => {
    const host = connect();
    const spec = connect();
    await Promise.all([waitForConnect(host), waitForConnect(spec)]);

    const created = await emitAck<RoomAck>(host, 'room:create', {
      name: 'Juragan E2E',
      nickname: 'Menza',
      color: '#FF6B6B',
      emoji: '🦊',
    });
    expect(created.ok).toBe(true);
    const room = created.room!;
    createdRoomIds.push(room.id);

    await emitAck(host, 'bot:add');
    await emitAck(host, 'room:setVisibility', { isPublic: true });
    host.emit('game:select', { gameType: 'juragan-kota' });
    await waitForCondition(() => getRoom(room.id)?.gameType === 'juragan-kota');

    let hostView: JuraganKotaView | null = null;
    host.on('game:state', (s) => {
      hostView = s as JuraganKotaView;
    });

    host.emit('game:start');
    await waitForCondition(() => GAMES.has(room.id) && hostView !== null);

    // Public spectator joins live and verifies anti-cheat projection
    const specStates: JuraganKotaView[] = [];
    const specActions: { type?: string }[] = [];
    spec.on('game:state', (s) => {
      specStates.push(s as JuraganKotaView);
    });
    spec.on('game:action', (a) => {
      specActions.push(a as { type?: string });
    });
    const specAck = await emitAck<SpectateAck>(spec, 'room:spectate', { pin: room.pin });
    expect(specAck.ok).toBe(true);
    const initialSpec = specAck.gameState as JuraganKotaView & { deck?: unknown };
    expect(initialSpec.deck).toBeUndefined();
    expect(initialSpec.players.every((p) => p.hand === undefined)).toBe(true);

    // Human sees own hand ONLY (not bot hand)
    expect(hostView!.players.find((p) => p.id === host.id)?.hand).toBeDefined();
    expect(hostView!.players.find((p) => p.id !== host.id)?.hand).toBeUndefined();

    // Inject a Tagih Utang card into host hand and 5M bank into bot so actionPending triggers deterministically
    const inst = GAMES.get(room.id)!;
    const rawState = inst.state as JuraganKotaState;
    const botId = rawState.players[1]!.id;
    rawState.players[0]!.hand.push(makeCard('e2e-tagih', 'tagih', 3, undefined, 'Tagih Utang'));
    rawState.players[1]!.bank.push(makeCard('e2e-bot-5m', 'money', 5, undefined, '5M'));

    // Human plays Tagih Utang targeting Bot -> Bot must respond automatically without blocking!
    host.emit('game:action', {
      type: 'jk:playAction',
      payload: { cardId: 'e2e-tagih', targetPlayerId: botId },
    });

    // Wait for Bot to respond: either pendingAction clears (bot paid) OR tolakChain opens waiting on host
    await waitForCondition(() => {
      const s = GAMES.get(room.id)?.state as JuraganKotaState | undefined;
      if (!s) return true;
      if (s.phase === 'play' && s.pendingAction === null && s.cardsPlayed >= 1) return true;
      if (s.phase === 'actionPending' && s.pendingAction?.tolakChain?.responderId === host.id) return true;
      return false;
    });

    // If bot countered with Tolak Mentah!, human accepts so pendingAction resolves
    const afterBotResp = GAMES.get(room.id)?.state as JuraganKotaState;
    if (afterBotResp.phase === 'actionPending' && afterBotResp.pendingAction?.tolakChain?.responderId === host.id) {
      host.emit('game:action', { type: 'jk:respondAccept' });
      await waitForCondition(() => (GAMES.get(room.id)?.state as JuraganKotaState).phase === 'play');
    }

    expect((GAMES.get(room.id)?.state as JuraganKotaState).pendingAction).toBeNull();

    // Trim host hand to <= 7 so jk:endTurn goes straight to Bot's turn
    const preEndState = GAMES.get(room.id)!.state as JuraganKotaState;
    preEndState.players[0]!.hand = preEndState.players[0]!.hand.slice(0, 5);
    // Keep bot from opening a blocking actionPending against human on this turn so bot completes its full turn autonomously
    preEndState.players[1]!.hand = [
      makeCard('e2e-bot-m2', 'money', 2, undefined, '2M'),
      makeCard('e2e-bot-p1', 'property', 1, ['kopi'], 'Kedai Kopi'),
    ];
    // Ensure top 2 cards drawn by bot at start of turn are also non-blocking (money)
    preEndState.deck.push(
      makeCard('e2e-draw-a', 'money', 1, undefined, '1M'),
      makeCard('e2e-draw-b', 'money', 2, undefined, '2M'),
    );

    const botBankBefore = preEndState.players[1]!.bank.length;
    const botPropsBefore = preEndState.players[1]!.properties.length;

    host.emit('game:action', { type: 'jk:endTurn' });

    // Wait for Bot to complete its entire turn and return currentTurn === 0 (human)
    await waitForCondition(() => {
      const s = GAMES.get(room.id)?.state as JuraganKotaState | undefined;
      if (!s) return true;
      return (
        s.currentTurn === 0 &&
        s.phase === 'play' &&
        (s.players[1]!.bank.length > botBankBefore || s.players[1]!.properties.length > botPropsBefore)
      );
    });

    const finalState = GAMES.get(room.id)?.state as JuraganKotaState;
    expect(finalState.currentTurn).toBe(0);
    expect(finalState.players[1]!.properties.length).toBeGreaterThan(botPropsBefore);

    // Every single live state received by the spectator must hide all hands and deck
    expect(specStates.length).toBeGreaterThan(0);
    expect(specActions.some((a) => a.type === 'jkUpdate')).toBe(true);
    for (const s of specStates) {
      expect((s as JuraganKotaView & { deck?: unknown }).deck).toBeUndefined();
      expect(s.players.every((p) => p.hand === undefined)).toBe(true);
    }
  });
});
