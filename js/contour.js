// 2値マスク → 輪郭ポリゴン(マーチングスクエア + 単純化)
import { boxBlur } from './image.js';

/**
 * マスクの輪郭を閉じたポリゴンの配列で返す(座標は画素単位、y は下向き)。
 * 穴も別のループとして含まれるので、EvenOdd 規則で塗ること。
 */
export function traceContours(mask, w, h, epsilon = 0.7) {
  const pad = 3;
  const W = w + pad * 2, H = h + pad * 2;
  const field = new Float32Array(W * H);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) field[(y + pad) * W + x + pad] = mask[y * w + x];
  }
  const f = boxBlur(field, W, H, 1); // ぼかしてギザギザを抑える
  const T = 0.47;

  const points = new Map(); // 辺 ID → 交点
  const links = new Map();  // 辺 ID → つながる辺 ID(2本)
  const edgePoint = (x0, y0, x1, y1) => {
    const id = (y0 * W + x0) * 2 + (y0 === y1 ? 0 : 1);
    if (!points.has(id)) {
      const a = f[y0 * W + x0], b = f[y1 * W + x1];
      const t = Math.min(0.98, Math.max(0.02, (T - a) / (b - a)));
      points.set(id, [x0 + (x1 - x0) * t - pad + 0.5, y0 + (y1 - y0) * t - pad + 0.5]);
    }
    return id;
  };
  const link = (a, b) => {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a).push(b);
    links.get(b).push(a);
  };

  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const tl = f[y * W + x] > T, tr = f[y * W + x + 1] > T;
      const br = f[(y + 1) * W + x + 1] > T, bl = f[(y + 1) * W + x] > T;
      const e = [];
      if (tl !== tr) e.push(edgePoint(x, y, x + 1, y));         // 上
      if (tr !== br) e.push(edgePoint(x + 1, y, x + 1, y + 1)); // 右
      if (bl !== br) e.push(edgePoint(x, y + 1, x + 1, y + 1)); // 下
      if (tl !== bl) e.push(edgePoint(x, y, x, y + 1));         // 左
      if (e.length === 2) link(e[0], e[1]);
      else if (e.length === 4) {
        // 鞍点:中央値でどちらをつなぐか決める
        const center = (f[y * W + x] + f[y * W + x + 1] + f[(y + 1) * W + x] + f[(y + 1) * W + x + 1]) / 4 > T;
        if (center === tl) { link(e[0], e[1]); link(e[2], e[3]); }
        else { link(e[0], e[3]); link(e[1], e[2]); }
      }
    }
  }

  const seen = new Set();
  const loops = [];
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let prev = -1, cur = start;
    while (!seen.has(cur)) {
      seen.add(cur);
      loop.push(points.get(cur));
      const [a, b] = links.get(cur);
      const next = a !== prev ? a : b;
      prev = cur;
      cur = next;
    }
    const simple = simplifyLoop(loop, epsilon);
    if (simple.length >= 3 && Math.abs(area(simple)) > 2) loops.push(simple);
  }
  return loops;
}

export function area(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return a / 2;
}

/** Douglas-Peucker 法(閉じたループ用) */
export function simplifyLoop(loop, eps) {
  if (loop.length < 8) return loop;
  let far = 0, best = -1;
  for (let i = 1; i < loop.length; i++) {
    const d = (loop[i][0] - loop[0][0]) ** 2 + (loop[i][1] - loop[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const a = rdp(loop.slice(0, far + 1), eps);
  const b = rdp(loop.slice(far).concat([loop[0]]), eps);
  return a.slice(0, -1).concat(b.slice(0, -1));
}

function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0];
  const [bx, by] = pts[pts.length - 1];
  const len = Math.hypot(bx - ax, by - ay) || 1;
  let idx = 0, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len;
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [pts[0], pts[pts.length - 1]];
  return rdp(pts.slice(0, idx + 1), eps).slice(0, -1).concat(rdp(pts.slice(idx), eps));
}
