import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraph, zoomAt } from '../public/graph.js';

test('route layout places parent above its branch and prevents card overlap', () => {
  const variants = [
    { id: 'root', parentId: null }, { id: 'a', parentId: 'root' },
    { id: 'b', parentId: 'root' }, { id: 'leaf', parentId: 'a' },
  ];
  const { positions, width, height } = layoutGraph(variants);
  assert.ok(positions.get('root').x < positions.get('a').x);
  assert.ok(positions.get('root').x < positions.get('b').x);
  assert.notEqual(positions.get('a').y, positions.get('b').y);
  assert.ok(positions.get('a').x < positions.get('leaf').x);
  for (const a of variants) for (const b of variants) {
    if (a === b) continue;
    const pa = positions.get(a.id), pb = positions.get(b.id);
    const overlap = pa.x < pb.x + 185 && pa.x + 185 > pb.x && pa.y < pb.y + 124 && pa.y + 124 > pb.y;
    assert.equal(overlap, false);
  }
  assert.ok(width > 185 && height > 124);
});

test('pointer anchored zoom preserves the world point and clamps limits', () => {
  const camera = { x: -80, y: 40, scale: 0.8 }, point = { x: 270, y: 130 };
  const before = { x: (point.x - camera.x) / camera.scale, y: (point.y - camera.y) / camera.scale };
  const next = zoomAt(camera, 1.5, point);
  assert.ok(Math.abs((point.x - next.x) / next.scale - before.x) < 1e-9);
  assert.ok(Math.abs((point.y - next.y) / next.scale - before.y) < 1e-9);
  assert.equal(zoomAt(camera, 100, point).scale, 2.5);
  assert.equal(zoomAt(camera, 0.001, point).scale, 0.1);
});

test('vertical layout centers parents above separate branches and lays out cyclic records once', () => {
  const variants = [
    { id: 'root' }, { id: 'left', parentId: 'root' }, { id: 'right', parentId: 'root' },
    { id: 'left-a', parentId: 'left' }, { id: 'left-b', parentId: 'left' },
    { id: 'right-a', parentId: 'right' },
    { id: 'cycle-a', parentId: 'cycle-b' }, { id: 'cycle-b', parentId: 'cycle-a' },
    { id: 'self', parentId: 'self' }, { id: 'orphan', parentId: 'missing' },
  ];
  const cardWidth = 224, cardHeight = 128;
  const { positions, width, height } = layoutGraph(variants, { orientation: 'vertical', cardWidth, cardHeight });
  assert.equal(positions.size, variants.length);
  for (const { id, parentId } of variants.slice(1, 6)) {
    assert.ok(positions.get(id).y > positions.get(parentId).y);
  }
  for (const [parent, first, last] of [['root', 'left', 'right'], ['left', 'left-a', 'left-b'], ['right', 'right-a', 'right-a']]) {
    assert.equal(positions.get(parent).x, (positions.get(first).x + positions.get(last).x) / 2);
  }
  const cards = [...positions.values()];
  for (const [i, a] of cards.entries()) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
    assert.ok(a.x + cardWidth < width && a.y + cardHeight < height);
    for (const b of cards.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= cardWidth || Math.abs(a.y - b.y) >= cardHeight);
    }
  }
});
