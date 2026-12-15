import test from 'node:test';
import assert from 'node:assert/strict';
import { homography } from '../js/homography.js';
import { findSquares, pickSheet, orient } from '../js/squares.js';

test('射影変換は4点を正しく写し、直線を保つ', () => {
  const from = [[0, 0], [100, 0], [100, 148], [0, 148]];
  const to = [[210, 90], [880, 140], [820, 1100], [150, 1000]];
  const map = homography(from, to);
  from.forEach((p, i) => map(...p).forEach((v, k) => assert.ok(Math.abs(v - to[i][k]) < 1e-6)));
  const [a, b, c] = [map(0, 0), map(50, 74), map(100, 148)]; // 対角線上の点
  assert.ok(Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-6);
});

const MM = [[9, 9], [91, 9], [91, 139], [9, 139]];
// 4px/mm で用紙を描く(黒い四角と、紛らわしい図形)
function sheetImage(squares) {
  const w = 400, h = 592;
  const gray = new Float32Array(w * h).fill(230);
  const rect = (x0, y0, x1, y1, v) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) gray[y * w + x] = v;
  };
  for (const [x, y] of squares) rect(x * 4 - 18, y * 4 - 18, x * 4 + 18, y * 4 + 18, 30);
  rect(150, 250, 186, 286, 30); // 絵の中の黒い四角
  rect(100, 350, 300, 450, 30);
  rect(108, 358, 292, 442, 230); // 輪郭だけの四角
  return { gray, w, h };
}

for (const [label, shown] of [['4個', MM], ['3個', [MM[0], MM[1], MM[3]]]]) {
  test(`四角の外形${label}から用紙の位置が分かる`, () => {
    const { gray, w, h } = sheetImage(shown);
    const hit = pickSheet(findSquares(gray, w, h), MM);
    assert.equal(hit.count, shown.length);
    const { points } = orient(hit.centers, new Map());
    points.forEach(([x, y], i) => assert.ok(Math.hypot(x - MM[i][0] * 4, y - MM[i][1] * 4) < 3, `${i}: ${x},${y}`));
  });
}

test('模様が1個読めれば、逆さでも向きが決まる', () => {
  const centers = [[0, 0], [82, 0], [82, 130], [0, 130]];
  const { points, sure } = orient(centers, new Map([[0, [82, 130]]]));
  assert.ok(sure);
  assert.deepEqual(points[0], [82, 130]);
});
