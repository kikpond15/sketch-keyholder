/** 4点以上の対応から射影変換を求め(最小二乗)、(x,y) → [x',y'] の関数を返す */
export function homography(from, to) {
  // 数値誤差を抑えるため、座標を原点付近の大きさ 1 程度にそろえてから解く
  const normalizer = (pts) => {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const k = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length || 1;
    return { cx, cy, k };
  };
  const a = normalizer(from), b = normalizer(to);
  const M = Array.from({ length: 8 }, () => new Array(9).fill(0)); // 正規方程式
  from.forEach((p, i) => {
    const x = (p[0] - a.cx) / a.k, y = (p[1] - a.cy) / a.k;
    const u = (to[i][0] - b.cx) / b.k, v = (to[i][1] - b.cy) / b.k;
    for (const row of [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]) {
      for (let r = 0; r < 8; r++) for (let c = 0; c < 9; c++) M[r][c] += row[r] * row[c];
    }
  });
  for (let c = 0; c < 8; c++) { // 掃き出し法
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 9; k++) M[r][k] -= f * M[c][k];
    }
  }
  const h = M.map((row, i) => row[8] / row[i]);
  return (x0, y0) => {
    const x = (x0 - a.cx) / a.k, y = (y0 - a.cy) / a.k;
    const z = h[6] * x + h[7] * y + 1;
    return [((h[0] * x + h[1] * y + h[2]) / z) * b.k + b.cx, ((h[3] * x + h[4] * y + h[5]) / z) * b.k + b.cy];
  };
}
