import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInk, closeGaps, removeSmall, floodRegion, warpQuad, labelComponents } from '../js/image.js';
import { traceContours, area } from '../js/contour.js';

const grid = (w, h, fn) => Uint8Array.from({ length: w * h }, (_, i) => (fn(i % w, Math.floor(i / w)) ? 1 : 0));

test('照明ムラがあっても線だけを抽出する', () => {
  const w = 200, h = 200;
  const isLine = (x, y) => y >= 95 && y < 107;
  const gray = Float32Array.from({ length: w * h }, (_, i) => {
    const x = i % w, y = Math.floor(i / w);
    return (240 - x * 0.6) * (isLine(x, y) ? 0.2 : 1);
  });
  const m = extractInk(gray, w, h, 50);
  assert.equal(m[100 * w + 10], 1);
  assert.equal(m[100 * w + 190], 1);
  assert.equal(m[30 * w + 190], 0);
});

test('小さな隙間を埋め、離れた線はつながない', () => {
  const m = grid(60, 20, (x, y) => y >= 8 && y < 12 && (x < 25 || x >= 30) && x < 55);
  const closed = closeGaps(m, 60, 20, 4);
  assert.equal(labelComponents(closed, 60, 20).sizes.length, 2);
  assert.equal(labelComponents(closeGaps(m, 60, 20, 1), 60, 20).sizes.length, 3);
});

test('微小な点の除去と塗りつぶし', () => {
  const m = grid(30, 30, (x, y) => (x === 1 && y === 1) || (x >= 5 && x <= 20 && y >= 5 && y <= 20 && (x === 5 || x === 20 || y === 5 || y === 20)));
  assert.equal(removeSmall(m, 30, 30, 4)[31], 0);
  assert.equal(floodRegion(m, 30, 30, 10, 10).length, 14 * 14);
});

test('輪郭: 輪の形は外周と内周の2本になる', () => {
  const m = grid(60, 60, (x, y) => {
    const d = Math.hypot(x - 30, y - 30);
    return d < 25 && d > 12;
  });
  const loops = traceContours(m, 60, 60);
  assert.equal(loops.length, 2);
  const [big, small] = loops.map((l) => Math.abs(area(l))).sort((a, b) => b - a);
  assert.ok(Math.abs(big - Math.PI * 25 ** 2) < 80, String(big));
  assert.ok(Math.abs(small - Math.PI * 12 ** 2) < 60, String(small));
});

test('画像の端に接する線も閉じた輪郭になる', () => {
  const loops = traceContours(grid(20, 20, () => true), 20, 20, 0.2);
  assert.equal(loops.length, 1);
  assert.ok(Math.abs(Math.abs(area(loops[0])) - 400) < 10);
});

test('台形補正: 全体を指定すれば同じ画像になる', () => {
  const rgba = Uint8ClampedArray.from({ length: 8 * 8 * 4 }, (_, i) => (i * 7) % 251);
  const out = warpQuad(rgba, 8, 8, [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }], 8, 8);
  assert.equal(out[4 * 27], rgba[4 * 27]);
});
