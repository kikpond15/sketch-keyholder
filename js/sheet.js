// 専用用紙(はがき 100×148mm)の読み取り。寸法は youshi/make.py と合わせる。

// ArUco マーカー ID 0〜3 の中心(左上・右上・右下・左下)
export const MARKERS_MM = [[9, 9], [91, 9], [91, 139], [9, 139]];
// 取り込む範囲(上の文字とマーカーは含まない)
export const AREA_MM = { x0: 3, y0: 16, x1: 97, y1: 132 };

import { homography } from './homography.js';
import { findSquares, pickSheet, orient } from './squares.js';
import { toGray } from './image.js';
export { homography };

const LIBRARY = 'https://cdn.jsdelivr.net/npm/js-aruco2@2.0.0/src/';
let library;

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('読み込み失敗: ' + url)); };
    document.head.append(s);
  });
}

function loadAruco() {
  library ??= (async () => {
    await loadScript(LIBRARY + 'cv.js');
    await loadScript(LIBRARY + 'aruco.js');
    return new window.AR.Detector({ dictionaryName: 'ARUCO_MIP_36h12' });
  })().catch((e) => { library = undefined; throw e; });
  return library;
}

function scaled(source, sx, sy, sw, sh, scale, filter = 'none') {
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale);
  c.height = Math.round(sh * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.filter = filter;
  g.drawImage(source, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return g.getImageData(0, 0, c.width, c.height);
}

// 輪郭を強調して、ぼやけたマーカーを読めるようにする
function sharpen(img) {
  const { width: w, height: h, data } = img;
  const src = data.slice();
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = (y * w + x) * 4;
      const around = (src[i - 8 + 1] + src[i + 8 + 1] + src[i - w * 8 + 1] + src[i + w * 8 + 1]) / 4;
      const v = src[i + 1] + (src[i + 1] - around) * 1.5;
      data[i] = data[i + 1] = data[i + 2] = v;
    }
  }
  return img;
}

/**
 * マーカーを探して Map(ID → 4隅[{x,y}]) を返す。
 * quick はカメラのプレビュー用で、手早く済ませる。
 */
export async function detectMarkers(source, quick = false) {
  const detector = await loadAruco();
  const W = source.width, H = source.height;
  const found = new Map();
  const scan = (img, ox, oy, scale) => {
    for (const m of detector.detect(img)) {
      if (m.id > 3 || found.has(m.id)) continue;
      found.set(m.id, m.corners.map((p) => ({ x: ox + p.x / scale, y: oy + p.y / scale })));
    }
    return found.size === 4;
  };
  // 1. 大きさを変えて探す(ピンぼけは縮小すると読めることがある)
  for (const s of quick ? [1, 0.5] : [1, 0.5, 0.75, 0.33]) {
    if (scan(scaled(source, 0, 0, W, H, s), 0, 0, s)) return found;
  }
  if (quick) return found;
  // 2. 輪郭を強調して探す
  for (const s of [1, 0.5]) {
    if (scan(sharpen(scaled(source, 0, 0, W, H, s, 'contrast(1.4)')), 0, 0, s)) return found;
  }
  // 3. 画像を区切って拡大して探す(小さく写ったマーカー向け)
  const tw = Math.round(W * 0.6), th = Math.round(H * 0.6);
  for (const [ox, oy] of [[0, 0], [W - tw, 0], [W - tw, H - th], [0, H - th]]) {
    for (const s of [1, 2]) {
      const img = scaled(source, ox, oy, tw, th, s);
      if (scan(s === 2 ? sharpen(img) : img, ox, oy, s)) return found;
    }
  }
  return found;
}

/** 黒い四角の外形から用紙を探す */
export function detectOutline(source) {
  const W = source.width, H = source.height;
  const base = Math.min(1, 1600 / Math.max(W, H));
  let best = null;
  for (const s of [base, base / 2]) {
    const img = scaled(source, 0, 0, W, H, s);
    const hit = pickSheet(findSquares(toGray(img.data, img.width, img.height), img.width, img.height), MARKERS_MM);
    if (hit && (!best || hit.count > best.count)) {
      best = { count: hit.count, centers: hit.centers.map(([x, y]) => [x / s, y / s]) };
    }
    if (best?.count === 4) break;
  }
  return best;
}

// 対角線の交点 = 斜めから撮っても正しい中心
function center([a, b, c, d]) {
  const rx = c.x - a.x, ry = c.y - a.y, sx = d.x - b.x, sy = d.y - b.y;
  const t = ((b.x - a.x) * sy - (b.y - a.y) * sx) / (rx * sy - ry * sx);
  return [a.x + rx * t, a.y + ry * t];
}

function areaResult(map, extra) {
  const { x0, y0, x1, y1 } = AREA_MM;
  const quad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => {
    const [px, py] = map(x, y);
    return { x: px, y: py };
  });
  return { quad, width: x1 - x0, height: y1 - y0, ...extra };
}

/**
 * 写真(canvas)から用紙を探す。
 * 成功: { quad, width, height, found: 読めた模様の数, method: 'marker'|'outline', squares, sure }
 * 失敗: { found }
 * 模様が4個読めなければ、黒い四角の外形(4個)、模様3個(または対角2個)、外形3個の順に使う。
 */
export async function findSheet(canvas) {
  const markers = await detectMarkers(canvas);
  const found = markers.size;
  const diagonal = (markers.has(0) && markers.has(2)) || (markers.has(1) && markers.has(3));
  const outline = found === 4 ? null : detectOutline(canvas);

  if (found === 4 || (outline?.count !== 4 && (found === 3 || diagonal))) {
    const from = [], to = [];
    for (const [id, corners] of markers) {
      const [cx, cy] = MARKERS_MM[id];
      // 隅の順番はマーカーの向きで 左上・右上・右下・左下
      [[-4.5, -4.5], [4.5, -4.5], [4.5, 4.5], [-4.5, 4.5]].forEach(([dx, dy], k) => {
        from.push([cx + dx, cy + dy]);
        to.push([corners[k].x, corners[k].y]);
      });
    }
    return areaResult(homography(from, to), { found, method: 'marker', sure: true });
  }
  if (!outline) return { found };
  const known = new Map([...markers].map(([id, c]) => [id, center(c)]));
  const { points, sure } = orient(outline.centers, known);
  return areaResult(homography(MARKERS_MM, points), { found, method: 'outline', squares: outline.count, sure });
}
