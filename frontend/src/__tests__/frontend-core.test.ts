import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tileToVisualPos, tileCenter, tileColor } from '../components/games/snakes-ladders/boardUtils';
import { buildSegments } from '../components/games/snakes-ladders/paths';
import { getRoomStoreState, setRoomStoreState, subscribeRoomStore } from '../lib/roomStore';

describe('Snakes & Ladders boardUtils (P0-5 boustrophedon consistency)', () => {
  it('maps even rows left-to-right and odd rows right-to-left', () => {
    assert.deepEqual(tileToVisualPos(0), { row: 0, col: 0 });
    assert.deepEqual(tileToVisualPos(9), { row: 0, col: 9 });
    assert.deepEqual(tileToVisualPos(10), { row: 1, col: 9 });
    assert.deepEqual(tileToVisualPos(16), { row: 1, col: 3 });
    assert.deepEqual(tileToVisualPos(19), { row: 1, col: 0 });
    assert.deepEqual(tileToVisualPos(99), { row: 9, col: 0 });
  });

  it('aligns tileCenter with tileToVisualPos + 0.5', () => {
    for (const tile of [0, 10, 16, 47, 80, 99]) {
      const { row, col } = tileToVisualPos(tile);
      assert.deepEqual(tileCenter(tile), { x: col + 0.5, y: row + 0.5 });
    }
  });

  it('clamps out-of-range tiles safely', () => {
    assert.deepEqual(tileToVisualPos(-5), { row: 0, col: 0 });
    assert.deepEqual(tileToVisualPos(200), { row: 9, col: 0 });
    assert.equal(typeof tileColor(16), 'string');
  });
});

describe('Snakes & Ladders buildSegments (P1-7 traversal accuracy)', () => {
  it('walks only to ladder bottom then slides up to top (never walks 38 tiles)', () => {
    const segs = buildSegments(0, 38, null, [1, 38], 1);
    assert.equal(segs.length, 2);
    assert.deepEqual(segs[0], { kind: 'walk', tiles: [1] });
    assert.equal(segs[1]?.kind, 'sliding');
    assert.equal(segs[1]?.tiles[0], 2);
    assert.equal(segs[1]?.tiles[segs[1]!.tiles.length - 1], 38);
  });

  it('walks forward to snake head then slides down to tail (never walks backwards)', () => {
    const segs = buildSegments(12, 6, [16, 6], null, 4);
    assert.equal(segs.length, 2);
    assert.deepEqual(segs[0], { kind: 'walk', tiles: [13, 14, 15, 16] });
    assert.equal(segs[1]?.kind, 'sliding');
    assert.equal(segs[1]?.tiles[0], 15);
    assert.equal(segs[1]?.tiles[segs[1]!.tiles.length - 1], 6);
  });

  it('walks up to 99 and bounces back on overshoot', () => {
    const segs = buildSegments(97, 96, null, null, 5);
    assert.deepEqual(segs, [{ kind: 'walk', tiles: [98, 99, 98, 97, 96] }]);
  });
});

describe('roomStore shallow-equality notification guard (P2-4)', () => {
  it('notifies only when state values actually change', () => {
    let calls = 0;
    const unsub = subscribeRoomStore(() => { calls += 1; });
    try {
      setRoomStoreState({ error: null, submitting: false });
      const baseline = calls;
      setRoomStoreState({ error: null, submitting: false });
      assert.equal(calls, baseline);

      setRoomStoreState({ error: 'Test error' });
      assert.equal(calls, baseline + 1);
      assert.equal(getRoomStoreState().error, 'Test error');

      setRoomStoreState({ error: null });
      assert.equal(calls, baseline + 2);
    } finally {
      unsub();
    }
  });
});
