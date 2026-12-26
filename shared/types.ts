// === Room & Player ===

export type GameType = 'snakes-ladders' | 'hangman' | 'sea-battle' | 'minesweeper' | 'juragan-kota';

export interface Player {
  id: string;
  nickname: string;
  color: string;
  emoji: string;
  isHost: boolean;
  isReady: boolean;
  joinedAt: number;
  // R1 (audit H-3): true while a mid-game disconnect sits inside its grace
  // window — the seat is kept (turn rotation untouched) until the player
  // rejoins via room:sync or the sweeper forfeits them. undefined = connected.
  disconnected?: boolean;
  isBot?: boolean;
}

export interface Room {
  id: string;
  pin: string;
  name: string;
  gameType: GameType | null;
  hostId: string;
  players: Player[];
  state: 'waiting' | 'playing' | 'finished';
  createdAt: number;
  isPublic?: boolean;
}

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

// === Socket Events ===

// Ack payload for room:create / room:join — replaces the old
// socket.once('room:created') pattern that leaked listeners on the singleton.
export interface RoomAck {
  ok: boolean;
  room?: Room;
  error?: string;
  // Server-issued secret token proving seat ownership on room:sync reconnects.
  seatToken?: string;
}

// Turn timer metadata attached to SyncAck and turn-advancing game:action events
// so clients can render an authoritative turn countdown synchronized to server time.
export interface TurnTimerMeta {
  turnRemainingMs: number;
  turnDurationMs: number;
}

// Ack payload for room:sync — gameState is the projected game snapshot and
// turnPlayerId tells a refreshing client whose turn it is without replaying events.
export interface SyncAck {
  ok: boolean;
  room?: Room;
  error?: string;
  gameState?: unknown;
  turnPlayerId?: string;
  turnRemainingMs?: number | null;
  turnDurationMs?: number;
}

// Discriminated union for all engine actions. Replaces `{ type: string }` so the
// compiler rejects unknown action types and mismatched payloads.
export type GameAction =
  | { type: 'roll' }
  | { type: 'guess'; payload: { letter: string } }
  | { type: 'fire' | 'reveal' | 'toggleFlag'; payload: { row: number; col: number } }
  | { type: 'autoPlace' }
  // SB-1: manual placement — the client sends CELL COORDINATES only; the
  // server rebuilds type/hits itself so untrusted input can't smuggle in a
  // mis-sized or pre-damaged fleet.
  | { type: 'placeShips'; payload: { ships: { cells: [number, number][] }[] } }
  | { type: 'pass' }
  | { type: 'jk:playBank'; payload: { cardId: string } }
  | { type: 'jk:playProperty'; payload: { cardId: string; color: DistrictColor } }
  | { type: 'jk:moveWildcard'; payload: { cardId: string; toColor: DistrictColor } }
  | {
      type: 'jk:playAction';
      payload: {
        cardId: string;
        color?: DistrictColor;
        targetPlayerId?: string;
        targetCardId?: string;
        myCardId?: string;
        targetColor?: DistrictColor;
      };
    }
  | { type: 'jk:respondPay'; payload: { cardIds: string[] } }
  | { type: 'jk:respondAccept' }
  | { type: 'jk:respondTolak' }
  | { type: 'jk:discard'; payload: { cardIds: string[] } }
  | { type: 'jk:endTurn' }
  | {
      type: 'config';
      payload?: {
        language?: 'id' | 'en';
        difficulty?: MinesweeperDifficulty;
        mode?: MinesweeperMode;
        bombMode?: 'fixed' | 'random' | 'custom';
        bombRange?: { min: number; max: number };
        customBombCount?: number;
      };
    };

export interface ServerToClientEvents {
  'player:update': (players: Player[]) => void;
  'game:started': (gameType: GameType) => void;
  'game:state': (state: unknown) => void;
  'game:action': (action: unknown) => void;
  'game:over': (data: { winnerId: string; winnerName: string }) => void;
  'chat:received': (data: { playerId: string; nickname: string; text: string }) => void;
  'reaction:received': (data: { playerId: string; nickname: string; emoji: string }) => void;
  'room:error': (data: { message: string }) => void;
  'room:state': (room: Room) => void;
  'lobby:rooms': (rooms: PublicRoomSummary[]) => void;
  'spectator:count': (count: number) => void;
  'spectate:ended': (data: { reason: string }) => void;
}

export interface ClientToServerEvents {
  'room:create': (data: { name: string; nickname: string; color: string; emoji: string }, callback: (ack: RoomAck) => void) => void;
  'room:join': (data: { pin: string; nickname: string; color: string; emoji: string }, callback: (ack: RoomAck) => void) => void;
  'room:leave': (callback?: (ack: { ok: boolean }) => void) => void;
  'room:returnToLobby': () => void;
  // R1 (audit H-3): nickname is optional and comes from the client's saved
  // identity (sessionStorage) — after a page reload the socket AND its
  // socket.data are brand new, so the server needs the name to match the
  // returning member (and restore a grace-window seat mid-game).
  'room:sync': (data: { pin: string; nickname?: string; seatToken?: string }, callback: (response: SyncAck) => void) => void;
  'player:ready': (data: { ready: boolean }) => void;
  'game:select': (data: { gameType: GameType }) => void;
  'game:start': () => void;
  // WS-E: 1-click rematch from finished game
  'game:rematch': () => void;
  'game:action': (data: GameAction) => void;
  'chat:message': (data: { text: string }) => void;
  'reaction:send': (data: { emoji: string }) => void;
  'bot:add': (callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  'bot:remove': (data: { botId: string }, callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  'room:setVisibility': (data: { isPublic: boolean }, callback?: (ack: { ok: boolean; error?: string }) => void) => void;
  'lobby:watch': () => void;
  'lobby:unwatch': () => void;
  'room:spectate': (data: { pin: string }, callback: (ack: SpectateAck) => void) => void;
  'room:leaveSpectate': (callback?: (ack: { ok: boolean }) => void) => void;
}

// === Game States ===

export interface SnakesLaddersState {
  players: { id: string; position: number; color: string }[];
  currentTurn: number;
  diceValue: number | null;
  // M7: 'animating' removed — engine never sets it. Use 'moving' for client-driven
  // animation phases (the client interpolates position changes during 'moving').
  phase: 'rolling' | 'moving' | 'done';
  snakes: [number, number][];
  ladders: [number, number][];
  winner: string | null;
}

export interface HangmanState {
  category: string;
  language: 'id' | 'en';
  phase: 'config' | 'playing';
  wordLength: number;
  guessedLetters: string[];
  correctLetters: (string | null)[];
  remainingAttempts: number;
  currentTurn: number;
  // H8: tighten winner type — engine uses 'team' (co-op win) or 'none'
  // (abandoned), or a specific playerId for solo win. Was `string | null`
  // which let TypeScript accept arbitrary garbage.
  winner: 'team' | 'none' | string | null;
}

// Client-facing projection of HangmanState. The secret word is stripped while
// playing and revealed on game-over. Shared with frontend so the view type is
// part of the public contract (was server-only in games/hangman.ts:5).
export type HangmanView = HangmanState & { playerOrder: string[] };

export interface Ship {
  type: string;
  cells: [number, number][];
  hits: number;
}

export interface SeaBattleState {
  player1Id: string;
  player2Id: string;
  currentTurn: string;
  phase: 'setup' | 'playing' | 'finished';
  winner: string | null;
  grid1: string[][];
  grid2: string[][];
  ships1: Ship[];
  ships2: Ship[];
}

// Per-player projection of SeaBattleState — the server strips opponent ship
// positions so a client cannot cheat by inspecting its own game:state payload.
// `'S'` (ship) markers are removed from the enemy grid; only `'H'` (hit) and
// `'M'` (miss) remain. Own grid + own ships are sent in full.
export interface SeaBattlePlayerView {
  player1Id: string;
  player2Id: string;
  currentTurn: string;
  phase: 'setup' | 'playing' | 'finished';
  winner: string | null;
  myGrid: string[][];
  enemyGrid: string[][];        // 'S' replaced with ' '
  myShips: Ship[];
  enemySunkShips: number;        // count of fully-sunk enemy ships (for HUD)
  // Count of opponent's placed ships. Used by the client to detect when the
  // other player has finished setup (and to drive the "Tempatkan Kapal"
  // button enable/disable state without exposing opponent ship positions).
  enemyShipsPlaced: number;
}

// === Minesweeper (co-op) ===

export type MinesweeperDifficulty = 'mudah' | 'sedang' | 'sulit' | 'ekstrem';
export type MinesweeperMode = 'santai' | 'tantangan';
export type CellState = 'hidden' | 'revealed' | 'flagged';

export interface Cell {
  hasBomb: boolean;
  adjacent: number;   // computed at init
  state: CellState;
}

export interface MinesweeperState {
  difficulty: MinesweeperDifficulty;
  mode: MinesweeperMode;
  // M6: phase field added — engine uses 'config' (pre-first-click) and
  // 'playing' (grid generated, accepting reveals). The grid is null until
  // the first reveal action triggers lazy generation (C6 first-click safety).
  phase: 'config' | 'playing';
  rows: number;
  cols: number;
  bombCount: number;
  // Server-side truth (never sent raw to clients while playing):
  grid: Cell[][] | null;     // null until first reveal (C6)
  revealedSafeCount: number;
  totalSafeCells: number;
  currentTurn: number;        // index into playerOrder
  playerOrder: string[];
  chainActive: boolean;       // tantangan mode: current player keeps playing
  winner: 'team' | 'none' | null;
}

// Client-facing projection (server sends this, bombs hidden):
export interface MinesweeperView {
  difficulty: MinesweeperDifficulty;
  mode: MinesweeperMode;
  phase: 'config' | 'playing';
  rows: number;
  cols: number;
  bombCount: number;
  cells: { state: CellState; adjacent: number; exploded?: boolean }[][];
  flagsUsed: number;
  currentTurn: number;
  // T1 (audit H4): socket ids in turn order. currentTurn is an index into this
  // array — without it a client recovering mid-game from a snapshot alone
  // cannot resolve "whose turn is index N", deadlocking every player's UI
  // (isMyTurn stayed false until the next turn event, which requires someone
  // to act first). Ids are already public via the player list — no leak.
  playerOrder: string[];
  chainActive: boolean;
  winner: 'team' | 'none' | null;
}

// === Juragan Kota (original 80-card Nusantara property card game) ===

export type DistrictColor =
  | 'kopi'
  | 'pasar'
  | 'hiburan'
  | 'kuliner'
  | 'pelabuhan'
  | 'wisata'
  | 'teknologi'
  | 'bisnis';

export type JuraganCardType =
  | 'money'
  | 'property'
  | 'wildcard'
  | 'rentDual'
  | 'rentWild'
  | 'draw2'
  | 'doubleRent'
  | 'traktir'
  | 'tagih'
  | 'sita'
  | 'tukar'
  | 'ambilAlih'
  | 'tolak';

export interface JuraganCard {
  id: string;
  type: JuraganCardType;
  name: string;
  value: number;
  colors?: DistrictColor[];
}

export interface DistrictSet {
  color: DistrictColor;
  cards: JuraganCard[];
}

export interface JuraganTolakChain {
  initiatorTargetId: string;
  responderId: string;
  depth: number;
}

export type JuraganPendingActionKind = 'pay' | 'sita' | 'tukar' | 'ambilAlih';

export interface JuraganPendingAction {
  kind: JuraganPendingActionKind;
  sourcePlayerId: string;
  targetPlayerIds: string[];
  respondedPlayerIds: string[];
  cardName: string;
  amount?: number;
  targetCardId?: string;
  myCardId?: string;
  targetColor?: DistrictColor;
  tolakChain?: JuraganTolakChain | null;
}

export type JuraganPhase = 'play' | 'actionPending' | 'discard' | 'finished';

export interface JuraganPlayerView {
  id: string;
  hand?: JuraganCard[];
  handCount: number;
  bank: JuraganCard[];
  properties: DistrictSet[];
}

// Client-facing anti-cheat projection: deck is stripped (deckCount only) and
// hand is populated solely for the viewing player (omitted for opponents & spectators).
export interface JuraganKotaView {
  players: JuraganPlayerView[];
  deckCount: number;
  discardCount: number;
  discardTop: JuraganCard | null;
  currentTurn: number;
  cardsPlayed: number;
  phase: JuraganPhase;
  rentMultiplier: number;
  pendingAction: JuraganPendingAction | null;
  winner: string | null;
  lastLog: string;
}
