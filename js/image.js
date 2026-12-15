// 画像処理(DOM に依存しない純粋な関数)

/** RGBA → グレースケール */
export function toGray(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  return g;
}

function pass(src, w, h, r, op) {
  // 分離型フィルタ(横 → 縦)
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const line = (from, to, start, step, n) => {
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - r), b = Math.min(n - 1, i + r);
      let v = op === 'max' ? -Infinity : 0;
      for (let k = a; k <= b; k++) {
        const s = from[start + k * step];
        if (op === 'max') { if (s > v) v = s; } else v += s;
      }
      to[start + i * step] = op === 'max' ? v : v / (b - a + 1);
    }
  };
  for (let y = 0; y < h; y++) line(src, tmp, y * w, 1, w);
  for (let x = 0; x < w; x++) line(tmp, out, x, w, h);
  return out;
}

export const boxBlur = (src, w, h, r) => pass(src, w, h, r, 'mean');

/** 紙の明るさ(影やムラを含む背景)を推定する */
function estimateBackground(gray, w, h) {
  const s = 4;
  const sw = Math.ceil(w / s), sh = Math.ceil(h / s);
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      small[y * sw + x] = gray[Math.min(h - 1, y * s + 2) * w + Math.min(w - 1, x * s + 2)];
    }
  }
  // 線より十分大きい半径の最大値フィルタで線を消してからならす
  const r = Math.max(4, Math.round(Math.max(sw, sh) / 16));
  const bg = boxBlur(pass(small, sw, sh, r, 'max'), sw, sh, r);
  return (x, y) => bg[Math.floor(y / s) * sw + Math.floor(x / s)];
}

/**
 * 線(インク)を抽出する。
 * sensitivity: 0..100(大きいほど薄い線も拾う)
 */
export function extractInk(gray, w, h, sensitivity) {
  const bg = estimateBackground(gray, w, h);
  const ratio = 0.45 + (sensitivity / 100) * 0.45;
  const smooth = boxBlur(gray, w, h, 1);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      mask[i] = smooth[i] < bg(x, y) * ratio ? 1 : 0;
    }
  }
  return mask;
}

/** 4近傍の連結成分ラベリング */
export function labelComponents(mask, w, h) {
  const labels = new Int32Array(w * h);
  const sizes = [0];
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    const id = sizes.length;
    let size = 0;
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      size++;
      const x = i % w;
      const visit = (j) => {
        if (mask[j] && !labels[j]) { labels[j] = id; stack.push(j); }
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < w * (h - 1)) visit(i + w);
    }
    sizes.push(size);
  }
  return { labels, sizes };
}

/** 小さな点(ノイズ)を取り除く */
export function removeSmall(mask, w, h, minSize) {
  const { labels, sizes } = labelComponents(mask, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = mask[i] && sizes[labels[i]] >= minSize ? 1 : 0;
  return out;
}

// 円形構造要素による膨張。境界画素から円を押印する。
function dilate(mask, w, h, r) {
  const out = mask.slice();
  const offsets = [];
  for (let dy = -r; dy <= r; dy++) {
    const half = Math.floor(Math.sqrt(r * r + r - dy * dy));
    offsets.push([dy, half]);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      if (x > 0 && x < w - 1 && y > 0 && y < h - 1 &&
          mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]) continue;
      for (const [dy, half] of offsets) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        out.fill(1, yy * w + Math.max(0, x - half), yy * w + Math.min(w - 1, x + half) + 1);
      }
    }
  }
  return out;
}

/** クロージング(膨張 → 収縮)で、半径 r 程度までの隙間を埋める */
export function closeGaps(mask, w, h, r) {
  if (r <= 0) return mask;
  // 画像の端で収縮が崩れないように余白を付ける
  const W = w + r * 2 + 2, H = h + r * 2 + 2, p = r + 1;
  const big = new Uint8Array(W * H);
  for (let y = 0; y < h; y++) big.set(mask.subarray(y * w, (y + 1) * w), (y + p) * W + p);
  const grown = dilate(big, W, H, r);
  for (let i = 0; i < grown.length; i++) grown[i] ^= 1;
  const shrunk = dilate(grown, W, H, r);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) out[y * w + x] = shrunk[(y + p) * W + x + p] ? 0 : 1;
  }
  return out;
}

/** 手描き修正レイヤー(1: 描き足し, 2: 消去)を重ねる */
export function applyEdits(auto, edits) {
  const out = new Uint8Array(auto.length);
  for (let i = 0; i < auto.length; i++) out[i] = edits[i] === 1 ? 1 : edits[i] === 2 ? 0 : auto[i];
  return out;
}

/** (sx,sy) を含む白い領域を塗りつぶす。塗った画素の index を返す */
export function floodRegion(mask, w, h, sx, sy) {
  const start = sy * w + sx;
  if (mask[start]) return [];
  const seen = new Uint8Array(w * h);
  const stack = [start], found = [];
  seen[start] = 1;
  while (stack.length) {
    const i = stack.pop();
    found.push(i);
    const x = i % w;
    const visit = (j) => {
      if (!mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
    };
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }
  return found;
}

/**
 * 射影変換:写真上の四角形(左上, 右上, 右下, 左下)を dw×dh の長方形に補正する
 */
export function warpQuad(rgba, w, h, quad, dw, dh) {
  const [p0, p1, p2, p3] = quad;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const k = (dx1 * dy3 - dx3 * dy1) / den;
  const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + k * p3.x, c = p0.x;
  const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + k * p3.y, f = p0.y;
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const v = (y + 0.5) / dh;
    for (let x = 0; x < dw; x++) {
      const u = (x + 0.5) / dw;
      const z = g * u + k * v + 1;
      const sx = Math.min(w - 1, Math.max(0, (a * u + b * v + c) / z - 0.5));
      const sy = Math.min(h - 1, Math.max(0, (d * u + e * v + f) / z - 0.5));
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const o = (y * dw + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = rgba[(y0 * w + x0) * 4 + ch] * (1 - fx) + rgba[(y0 * w + x1) * 4 + ch] * fx;
        const bot = rgba[(y1 * w + x0) * 4 + ch] * (1 - fx) + rgba[(y1 * w + x1) * 4 + ch] * fx;
        out[o + ch] = top * (1 - fy) + bot * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}
