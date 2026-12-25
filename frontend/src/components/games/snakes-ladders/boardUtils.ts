// Shared board geometry for the 2D Ular Tangga board.
// Tile indices follow the server convention: 0-99 (display adds +1).
//
// Layout is boustrophedon (zigzag) like a real Snakes & Ladders board:
//   row 0 (tiles 0-9):   left -> right
//   row 1 (tiles 10-19): right -> left
//   row 2 (tiles 20-29): left -> right
//   ...alternating every row.

export const GRID_SIZE = 10;

/** Clamp a tile index into the 0-99 range. Internal helper. */
function clampTile(tile: number): number {
  return Math.max(0, Math.min(99, Math.floor(tile)));
}

/** Visual (rendered) grid coordinates for a tile.
 *  Boustrophedon: odd rows run right-to-left, so the visual column is
 *  flipped relative to the numbering-order column. */
export function tileToVisualPos(tile: number): { row: number; col: number } {
  const clamped = clampTile(tile);
  const row = Math.floor(clamped / GRID_SIZE);
  const colRaw = clamped % GRID_SIZE;
  const col = row % 2 === 1 ? GRID_SIZE - 1 - colRaw : colRaw;
  return { row, col };
}

/** Tile center in visual grid units (SVG `viewBox` coordinates). */
export function tileCenter(tile: number): { x: number; y: number } {
  const { row, col } = tileToVisualPos(tile);
  return { x: col + 0.5, y: row + 0.5 };
}

/** 4-color pastel palette for the 2D board checker. */
export const TILE_PALETTE: readonly string[] = ['#FFF5F7', '#FFE4EC', '#E5F4FB', '#FFEFD8'];

/** Safe palette lookup. `idx & 3` always lands in [0..3]. */
export function paletteColor(idx: number): string {
  return TILE_PALETTE[idx & 3] as string;
}

/** Alternating checker-style pastel for a tile index (boustrophedon-aware). */
export function tileColor(tile: number): string {
  const { row, col } = tileToVisualPos(tile);
  return paletteColor(row + col);
}
