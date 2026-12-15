import { toGray, extractInk, removeSmall, closeGaps, applyEdits, floodRegion, warpQuad } from './image.js';
import { findSheet, detectMarkers, detectOutline } from './sheet.js';

const $ = (id) => document.getElementById(id);
const WORK = 800; // 認識に使う画像の長辺(画素)
const BRUSH_STEP = 6; // 太さ1段階あたりの画素数(直径)
const brushRadius = () => (+$('brush').value * BRUSH_STEP) / 2;
const SPECK = 12; // これより小さい点(画素数)は自動で除く

const state = {
  source: null,   // 撮影した写真 (canvas)
  quad: [],       // 切り抜きの4隅
  image: null,    // 補正後の画像 (canvas)
  gray: null, w: 0, h: 0,
  auto: null,     // 自動認識した線
  edits: null,    // 手描き修正 0:なし 1:追加 2:消去
  mask: null,     // 最終的な線
  undo: [], redo: [],
  tool: 'pen',
  ringPos: null,  // {x,y} 画素座標。null なら自動
};

// ---------- 画面切り替え ----------
function goStep(n) {
  document.querySelectorAll('.step').forEach((s) => s.classList.toggle('active', s.id === 'step' + n));
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.step == n));
  if (n == 3) rebuild();
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => goStep(b.dataset.step)));

document.querySelectorAll('input[type=range]').forEach((input) => {
  const out = input.parentElement.querySelector('output');
  const show = () => { out.textContent = input.value + (out.dataset.unit || ''); };
  input.addEventListener('input', show);
  show();
});

// ---------- ① 取り込み ----------
const photo = $('photo');

function setSource(img, sw, sh, inset = 0.03) {
  const scale = Math.min(1, 2400 / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale);
  c.height = Math.round(sh * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  state.source = c;
  const x0 = c.width * inset, y0 = c.height * inset, x1 = c.width - x0, y1 = c.height - y0;
  state.quad = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  $('cropTools').hidden = false;
  drawPhoto();
}

function drawPhoto() {
  const src = state.source;
  photo.width = src.width;
  photo.height = src.height;
  const g = photo.getContext('2d');
  g.drawImage(src, 0, 0);
  const unit = Math.max(src.width, src.height) / 100;
  g.strokeStyle = '#2f6fed';
  g.lineWidth = unit * 0.4;
  g.beginPath();
  state.quad.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
  g.closePath();
  g.stroke();
  g.fillStyle = '#2f6fedaa';
  for (const p of state.quad) {
    g.beginPath();
    g.arc(p.x, p.y, unit * 1.8, 0, Math.PI * 2);
    g.fill();
  }
}

function canvasPoint(canvas, e) {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
}

let corner = -1;
photo.addEventListener('pointerdown', (e) => {
  if (!state.source) return;
  const p = canvasPoint(photo, e);
  const dist = state.quad.map((q) => Math.hypot(q.x - p.x, q.y - p.y));
  const i = dist.indexOf(Math.min(...dist));
  if (dist[i] > Math.max(photo.width, photo.height) * 0.08) return;
  corner = i;
  photo.setPointerCapture(e.pointerId);
});
photo.addEventListener('pointermove', (e) => {
  if (corner < 0) return;
  const p = canvasPoint(photo, e);
  state.quad[corner] = {
    x: Math.min(photo.width, Math.max(0, p.x)),
    y: Math.min(photo.height, Math.max(0, p.y)),
  };
  drawPhoto();
});
for (const ev of ['pointerup', 'pointercancel']) photo.addEventListener(ev, () => { corner = -1; });

$('file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    setSource(bmp, bmp.width, bmp.height);
    importSheet();
  } catch {
    alert('この画像は読み込めませんでした。JPEG か PNG を選んでください。');
  }
});

$('rotate').addEventListener('click', () => {
  const src = state.source;
  const c = document.createElement('canvas');
  c.width = src.height;
  c.height = src.width;
  const g = c.getContext('2d');
  g.translate(c.width, 0);
  g.rotate(Math.PI / 2);
  g.drawImage(src, 0, 0);
  setSource(c, c.width, c.height);
});

// Web カメラ
let stream = null;
$('webcam').addEventListener('click', async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
  } catch {
    alert('カメラを使えません。カメラの許可を確認してください(http の場合は localhost でのみ使えます)。「写真を撮る・選ぶ」も使えます。');
    return;
  }
  $('video').srcObject = stream;
  $('camDialog').showModal();
  watchCamera(stream);
});

// 撮影前に、マーカーが読めているかを表示する
async function watchCamera(mine) {
  const v = $('video'), overlay = $('overlay'), status = $('camStatus');
  let streak = 0;
  status.textContent = 'マーカーを探しています…';
  while ($('camDialog').open && stream === mine) {
    await new Promise((r) => setTimeout(r, 250));
    if (!v.videoWidth || !$('camDialog').open || stream !== mine) continue;
    const scale = Math.min(1, 1280 / v.videoWidth);
    const frame = document.createElement('canvas');
    frame.width = Math.round(v.videoWidth * scale);
    frame.height = Math.round(v.videoHeight * scale);
    frame.getContext('2d').drawImage(v, 0, 0, frame.width, frame.height);
    let markers, squares = 0;
    try {
      markers = await detectMarkers(frame, true);
      if (markers.size < 4) squares = detectOutline(frame)?.count ?? 0;
    } catch (e) {
      console.error(e);
      status.textContent = 'マーカー読み取りを準備できません。そのまま撮影できます。';
      return;
    }
    if (!$('camDialog').open || stream !== mine) return;
    overlay.width = frame.width;
    overlay.height = frame.height;
    const g = overlay.getContext('2d');
    g.strokeStyle = '#22c55e';
    g.lineWidth = frame.width / 200;
    for (const corners of markers.values()) {
      g.beginPath();
      corners.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.stroke();
    }
    const outline = markers.size < 4 ? `・四角 ${squares} / 4` : '';
    status.textContent = `マーカー ${markers.size} / 4${outline}  (カメラ ${v.videoWidth}×${v.videoHeight})`;
    // 模様が4個読めるか、四角の外形が4個そろい模様が1個以上(向きが分かる)なら撮れる
    streak = markers.size === 4 || (squares === 4 && markers.size > 0) ? streak + 1 : 0;
    if (streak >= 3 && $('autoShot').checked) $('shutter').click();
  }
}
$('camDialog').addEventListener('close', () => {
  stream?.getTracks().forEach((t) => t.stop());
  $('overlay').getContext('2d').clearRect(0, 0, $('overlay').width, $('overlay').height);
});
$('camClose').addEventListener('click', () => $('camDialog').close());
$('shutter').addEventListener('click', () => {
  const v = $('video');
  if (!v.videoWidth) return;
  setSource(v, v.videoWidth, v.videoHeight);
  $('camDialog').close();
  importSheet();
});

// テンプレート(外形の線だけ)
const circle = (g, x, y, r) => { g.moveTo(x + r, y); g.arc(x, y, r, 0, Math.PI * 2); };
const polygon = (g, pts) => { pts.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.closePath(); };
const TEMPLATES = {
  circle: [(g) => circle(g, 450, 450, 320)],
  square: [(g) => g.rect(160, 160, 580, 580)],
  triangle: [(g) => polygon(g, [[450, 130], [800, 730], [100, 730]])],
  cat: [
    (g) => circle(g, 450, 500, 270),
    (g) => polygon(g, [[450, 500], [210, 378], [200, 130], [392, 236]]),
    (g) => polygon(g, [[450, 500], [690, 378], [700, 130], [508, 236]]),
  ],
  bear: [
    (g) => circle(g, 450, 500, 270),
    (g) => circle(g, 240, 280, 120),
    (g) => circle(g, 660, 280, 120),
  ],
};

function drawTemplate(shapes) {
  const c = document.createElement('canvas');
  c.width = c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 900, 900);
  g.strokeStyle = '#1c1c22';
  g.lineWidth = 64;
  g.lineJoin = 'round';
  // 太い線を引いてから内側を白で塗ると、重ねた図形の外周だけが残る
  for (const shape of shapes) { g.beginPath(); shape(g); g.stroke(); }
  for (const shape of shapes) { g.beginPath(); shape(g); g.fill(); }
  return c;
}

function useTemplate(name) {
  $('sheetStatus').textContent = '';
  setSource(drawTemplate(TEMPLATES[name]), 900, 900, 0);
  $('apply').click(); // 傾き補正は不要なので、そのまま②へ
  // ①の画面には、切り抜きの丸なしでテンプレートを表示しておく
  photo.getContext('2d').drawImage(state.source, 0, 0);
  state.source = null;
  $('cropTools').hidden = true;
}
document.querySelectorAll('[data-template]').forEach((b) => b.addEventListener('click', () => useTemplate(b.dataset.template)));

$('apply').addEventListener('click', () => {
  const src = state.source;
  const q = state.quad;
  const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const qw = (len(q[0], q[1]) + len(q[3], q[2])) / 2;
  const qh = (len(q[0], q[3]) + len(q[1], q[2])) / 2;
  if (qw < 20 || qh < 20) return alert('切り抜き範囲が小さすぎます。');
  importQuad(q, qw, qh);
});

// 専用用紙なら、マーカーを読んで自動で取り込む
async function importSheet() {
  const src = state.source;
  const status = $('sheetStatus');
  status.textContent = 'マーカーを探しています…';
  $('cropTools').hidden = true;
  let sheet = null;
  try {
    sheet = await findSheet(src);
  } catch (e) {
    console.error(e);
  }
  if (state.source !== src) return; // 待つ間に別の操作がされた
  if (sheet?.quad) {
    status.textContent = sheetMessage(sheet);
    importQuad(sheet.quad, sheet.width, sheet.height);
    return;
  }
  $('cropTools').hidden = false;
  status.textContent = sheet
    ? `⚠ 用紙の位置が分かりません(読めたマーカー${sheet.found}個)。4つすべてが写るように撮り直すか、下の手順で角を合わせてください。`
    : '⚠ マーカー読み取りの準備に失敗しました。インターネット接続を確認するか、下の手順で角を合わせてください。';
}

function sheetMessage({ method, found, squares, sure }) {
  if (method === 'marker') {
    return found === 4 ? '✅ 用紙を読み取りました' : `✅ マーカー${found}個で取り込みました。②で絵がずれていないか確認してください。`;
  }
  let text = `✅ 四角の外形${squares}個で取り込みました。`;
  if (squares < 4) text += '②で絵がずれていないか確認してください。';
  if (!sure) text += '上下が逆なら「180°回転」を押してください。';
  return text;
}

/** 写真上の四角形 q を、縦横比 qw:qh の画像に補正して②へ */
function importQuad(q, qw, qh) {
  const src = state.source;
  const scale = WORK / Math.max(qw, qh);
  const w = Math.round(qw * scale), h = Math.round(qh * scale);
  const data = src.getContext('2d').getImageData(0, 0, src.width, src.height).data;
  const warped = warpQuad(data, src.width, src.height, q, w, h);

  const img = document.createElement('canvas');
  img.width = w;
  img.height = h;
  img.getContext('2d').putImageData(new ImageData(warped, w, h), 0, 0);
  Object.assign(state, {
    image: img, w, h, gray: toGray(warped, w, h),
    edits: new Uint8Array(w * h), undo: [], redo: [], ringPos: null,
  });
  $('edit').width = w;
  $('edit').height = h;
  document.querySelectorAll('nav button').forEach((b) => { b.disabled = false; });
  recognize();
  goStep(2);
  // 外形で取り込んだときの注意は、②の画面にも出す
  const note = $('sheetStatus').textContent;
  $('editNote').textContent = /確認|回転/.test(note) ? note : '';
}

$('turn').addEventListener('click', () => {
  if (!state.mask) return;
  const { w, h } = state;
  const img = document.createElement('canvas');
  img.width = w;
  img.height = h;
  const g = img.getContext('2d');
  g.translate(w, h);
  g.rotate(Math.PI);
  g.drawImage(state.image, 0, 0);
  // 180° 回転は画素の並びを逆にするだけ
  const turnEdits = (a) => a.slice().reverse();
  const turnPoint = (p) => p && { x: w - p.x, y: h - p.y };
  const turnSnap = (s) => ({ edits: turnEdits(s.edits), ringPos: turnPoint(s.ringPos) });
  Object.assign(state, {
    image: img,
    gray: state.gray.slice().reverse(),
    edits: turnEdits(state.edits),
    ringPos: turnPoint(state.ringPos),
    undo: state.undo.map(turnSnap),
    redo: state.redo.map(turnSnap),
  });
  recognize();
});

// ---------- ② 認識と修正 ----------
const edit = $('edit');
const layer = document.createElement('canvas');

function recognize() {
  if (!state.gray) return;
  const { gray, w, h } = state;
  let m = extractInk(gray, w, h, +$('sens').value);
  m = removeSmall(m, w, h, SPECK); // カメラのざらつきだけ除く。ゴミは消しゴムで消す
  state.auto = closeGaps(m, w, h, +$('gap').value);
  refresh();
}

function refresh() {
  state.mask = applyEdits(state.auto, state.edits);
  drawEdit();
}

let cursor = null;
function drawEdit() {
  const { w, h, mask, edits } = state;
  const g = edit.getContext('2d');
  g.clearRect(0, 0, w, h);
  if ($('showPhoto').checked) {
    g.globalAlpha = 0.25;
    g.drawImage(state.image, 0, 0);
    g.globalAlpha = 1;
  }
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    if (mask[i]) img.data.set([28, 28, 34, 255], i * 4); // 手描きも枠と同じ黒
  }
  layer.width = w;
  layer.height = h;
  layer.getContext('2d').putImageData(img, 0, 0);
  g.drawImage(layer, 0, 0);

  if (state.ringPos) {
    g.strokeStyle = '#e11d48';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(state.ringPos.x, state.ringPos.y, 16, 0, Math.PI * 2);
    g.stroke();
  }
  if (cursor && (state.tool === 'pen' || state.tool === 'erase')) {
    g.strokeStyle = state.tool === 'pen' ? '#1c1c22' : '#e11d48';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cursor.x, cursor.y, brushRadius(), 0, Math.PI * 2);
    g.stroke();
  }
}

function pushUndo() {
  state.undo.push({ edits: state.edits.slice(), ringPos: state.ringPos });
  if (state.undo.length > 30) state.undo.shift();
  state.redo = [];
}
function travel(from, to) {
  const snap = from.pop();
  if (!snap) return;
  to.push({ edits: state.edits, ringPos: state.ringPos });
  state.edits = snap.edits;
  state.ringPos = snap.ringPos;
  refresh();
}
$('undo').addEventListener('click', () => travel(state.undo, state.redo));
$('redo').addEventListener('click', () => travel(state.redo, state.undo));
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || !state.edits) return;
  e.preventDefault();
  $(e.shiftKey ? 'redo' : 'undo').click();
});

function stroke(a, b) {
  const { w, h, edits, auto, mask } = state;
  const r = brushRadius();
  const value = state.tool === 'pen' ? 1 : 2;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, r / 3)));
  for (let s = 0; s <= steps; s++) {
    const cx = a.x + ((b.x - a.x) * s) / steps, cy = a.y + ((b.y - a.y) * s) / steps;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > r * r) continue;
        const i = y * w + x;
        edits[i] = value;
        mask[i] = value === 1 ? 1 : 0;
      }
    }
  }
}

let last = null;
edit.addEventListener('pointerdown', (e) => {
  if (!state.mask) return;
  const p = canvasPoint(edit, e);
  const x = Math.min(state.w - 1, Math.max(0, Math.floor(p.x)));
  const y = Math.min(state.h - 1, Math.max(0, Math.floor(p.y)));
  if (state.tool === 'ring') {
    pushUndo();
    state.ringPos = p;
    drawEdit();
  } else if (state.tool === 'fill') {
    const region = floodRegion(state.mask, state.w, state.h, x, y);
    if (!region.length) return;
    pushUndo();
    for (const i of region) state.edits[i] = 1;
    refresh();
  } else {
    pushUndo();
    edit.setPointerCapture(e.pointerId);
    last = p;
    stroke(p, p);
    drawEdit();
  }
});
edit.addEventListener('pointermove', (e) => {
  if (!state.mask) return;
  cursor = canvasPoint(edit, e);
  if (last) {
    stroke(last, cursor);
    last = cursor;
  }
  drawEdit();
});
for (const ev of ['pointerup', 'pointercancel']) edit.addEventListener(ev, () => { last = null; });
edit.addEventListener('pointerleave', () => { cursor = null; if (state.mask) drawEdit(); });

document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => {
  state.tool = b.dataset.tool;
  document.querySelectorAll('.tool').forEach((t) => t.classList.toggle('active', t === b));
}));
for (const id of ['sens', 'gap']) $(id).addEventListener('change', recognize);
$('showPhoto').addEventListener('change', () => state.mask && drawEdit());
$('ringAuto').addEventListener('click', () => {
  if (!state.ringPos) return;
  pushUndo();
  state.ringPos = null;
  drawEdit();
});
$('to3d').addEventListener('click', () => goStep(3));

// ---------- ③ 3D ----------
let current = null;
let modelModule = null;
let generation = 0;

function readParams() {
  const n = (id) => +$(id).value;
  return {
    useBase: $('useBase').checked, size: n('size'), base: n('base'), height: n('height'),
    margin: n('margin'), thicken: n('thicken'), hole: n('hole'), rim: n('rim'),
  };
}

async function rebuild() {
  if (!state.mask) return;
  const gen = ++generation;
  const info = $('info');
  $('download').disabled = true;
  info.textContent = '3D モデルを作成中…';
  try {
    modelModule ??= await import('./model.js');
    const result = await modelModule.buildModel(state.mask, state.w, state.h, readParams(), state.ringPos);
    if (gen !== generation) return;
    current = result;
    modelModule.showModel($('view'), result);
    const [x, y, z] = result.dims.map((v) => v.toFixed(1));
    info.innerHTML = `仕上がり: ${x} × ${y} × ${z} mm<br>` +
      (result.parts > 1
        ? `<span class="warn">⚠ ${result.parts} 個のパーツに分かれています。「土台をつける」「ふち」を使うか、②で線をつないでください。</span>`
        : '✅ 1つにつながっています');
    $('download').disabled = false;
  } catch (err) {
    console.error(err);
    if (gen !== generation) return;
    current = null;
    info.innerHTML = '';
    const span = document.createElement('span');
    span.className = 'error';
    span.textContent = 'モデルを作れませんでした: ' + err.message;
    info.append(span);
  }
}

let timer;
for (const id of ['useBase', 'size', 'base', 'height', 'margin', 'thicken', 'hole', 'rim']) {
  $(id).addEventListener('input', () => {
    $('margin').disabled = !$('useBase').checked;
    $('download').disabled = true;
    clearTimeout(timer);
    timer = setTimeout(rebuild, 250);
  });
}

$('download').addEventListener('click', () => {
  if (!current) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([modelModule.toSTL(current.mesh)], { type: 'model/stl' }));
  const stamp = new Date().toLocaleString('sv').replace(/\D/g, '');
  a.download = `keyholder_${stamp}.stl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// 起動時は丸のテンプレートを表示する
useTemplate('circle');
goStep(1);
