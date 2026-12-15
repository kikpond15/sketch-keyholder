// マーカーの模様は読まず、黒い四角の外形だけで用紙を探す(DOM に依存しない)
import { labelComponents } from './image.js';
import { homography } from './homography.js';

/** 周囲の平均より暗い画素を 1 にする */
function darkMask(gray, w, h, radius, ratio) {
  const sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w, x + radius + 1);
      const total = sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0];
      mask[y * w + x] = gray[y * w + x] < (total / ((x1 - x0) * (y1 - y0))) * ratio ? 1 : 0;
    }
  }
  return mask;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const farthest = (pts, score) => pts.reduce((best, p) => (score(p) > score(best) ? p : best), pts[0]);

/** 中まで詰まった四角らしい黒い領域を返す: [{ corners, center, side }] */
export function findSquares(gray, w, h) {
  const mask = darkMask(gray, w, h, Math.round(Math.max(w, h) / 30), 0.75);
  const { labels, sizes } = labelComponents(mask, w, h);
  const minSize = 40, maxSide = Math.max(w, h) / 6;
  // 領域ごとに、行ごとの左端と右端を集める
  const rows = sizes.map(() => new Map());
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const id = labels[y * w + x];
      if (!id || sizes[id] < minSize || sizes[id] > maxSide * maxSide) continue;
      const r = rows[id].get(y);
      if (r) r[1] = x; else rows[id].set(y, [x, x]);
    }
  }
  const squares = [];
  for (let id = 1; id < sizes.length; id++) {
    if (rows[id].size < 6 || rows[id].size > maxSide * 1.5) continue;
    let filled = 0, mx = 0, my = 0;
    const edge = [];
    for (const [y, [a, b]] of rows[id]) {
      const n = b - a + 1;
      filled += n;
      mx += ((a + b + 1) / 2) * n;
      my += (y + 0.5) * n;
      edge.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
    }
    // 輪郭だけの四角(描いた線)は中が白いので除く
    if (sizes[id] / filled < 0.35) continue;
    const c = [mx / filled, my / filled];
    const p0 = farthest(edge, (p) => dist(p, c));
    const p2 = farthest(edge, (p) => dist(p, p0));
    const p1 = farthest(edge, (p) => cross(p0, p, p2));
    const p3 = farthest(edge, (p) => -cross(p0, p, p2));
    const corners = [p0, p1, p2, p3];
    const sides = corners.map((p, i) => dist(p, corners[(i + 1) % 4]));
    const short = Math.min(...sides), long = Math.max(...sides);
    const area = (Math.abs(cross(p0, p1, p2)) + Math.abs(cross(p0, p2, p3))) / 2;
    if (short < 5 || long > maxSide || long / short > 1.7) continue;
    if (filled / area < 0.85 || filled / area > 1.2) continue;
    squares.push({ corners, center: c, side: (short + long) / 2 });
  }
  return squares;
}

// 画面上で時計回りに並べる
function clockwise(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return [...pts].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
}

/**
 * 四角の中から、用紙のマーカーの並びに合う組を選ぶ。
 * mm: マーカー中心 [左上, 右上, 右下, 左下], size: マーカーの一辺(mm)
 * 戻り値 { centers: 時計回り(centers[0]→[1] が短い辺), count: 見つけた四角の数 } または null
 */
export function pickSheet(squares, mm, size = 9) {
  const list = [...squares].sort((a, b) => b.side - a.side).slice(0, 40);
  let best = null;
  const evaluate = (members, points) => {
    let p = clockwise(points);
    if (dist(p[0], p[1]) + dist(p[2], p[3]) > dist(p[1], p[2]) + dist(p[3], p[0])) p = [...p.slice(1), p[0]];
    const toMm = homography(p, mm);
    let error = 0;
    for (const s of members) { // 用紙の上に戻すと、どれも 9mm 角になるはず
      const c = s.corners.map((q) => toMm(...q));
      for (let i = 0; i < 4; i++) {
        const e = Math.abs(dist(c[i], c[(i + 1) % 4]) - size) / size;
        if (!(e < 0.4)) return;
        error += e;
      }
    }
    const area = Math.abs(cross(p[0], p[1], p[2])) + Math.abs(cross(p[0], p[2], p[3]));
    const score = members.length * 10 - error / members.length * 5 + Math.sqrt(area) / 1000;
    if (!best || score > best.score) best = { score, centers: p, count: members.length };
  };
  const similar = (m) => Math.max(...m.map((s) => s.side)) / Math.min(...m.map((s) => s.side)) < 1.5;
  const n = list.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) {
    const three = [list[a], list[b], list[c]];
    if (!similar(three)) continue;
    for (let d = c + 1; d < n; d++) {
      const four = [...three, list[d]];
      if (!similar(four)) continue;
      const p = clockwise(four.map((s) => s.center));
      const convex = p.every((q, i) => cross(q, p[(i + 1) % 4], p[(i + 2) % 4]) > 0);
      if (convex) evaluate(four, p);
    }
    // 3個しかない場合: 直角の角を見つけて、4個目の位置を推定する
    if (best && best.count === 4) continue;
    for (let k = 0; k < 3; k++) {
      const corner = three[k].center, u = three[(k + 1) % 3].center, v = three[(k + 2) % 3].center;
      const lu = dist(corner, u), lv = dist(corner, v);
      const cos = ((u[0] - corner[0]) * (v[0] - corner[0]) + (u[1] - corner[1]) * (v[1] - corner[1])) / (lu * lv);
      const ratio = Math.max(lu, lv) / Math.min(lu, lv);
      if (Math.abs(cos) > 0.25 || ratio < 1.3 || ratio > 1.9) continue;
      evaluate(three, [corner, u, v, [u[0] + v[0] - corner[0], u[1] + v[1] - corner[1]]]);
    }
  }
  return best && { centers: best.centers, count: best.count };
}

/**
 * pickSheet の4点を [左上, 右上, 右下, 左下] に並べ替える。
 * known: 模様まで読めたマーカー Map(ID → 中心)。1個でもあれば向きが確定する。
 */
export function orient(centers, known) {
  for (const [id, c] of known) {
    const k = centers.reduce((best, p, i) => (dist(p, c) < dist(centers[best], c) ? i : best), 0);
    const shift = (k - id + 4) % 4;
    if (shift % 2) continue; // 短い辺と長い辺が合わないので誤り
    return { points: [0, 1, 2, 3].map((i) => centers[(i + shift) % 4]), sure: true };
  }
  // 手がかりがなければ、上にある方を上とみなす
  const upright = centers[0][1] + centers[1][1] <= centers[2][1] + centers[3][1];
  return { points: upright ? centers : [...centers.slice(2), ...centers.slice(0, 2)], sure: false };
}
