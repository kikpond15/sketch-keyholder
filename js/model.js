// 輪郭 → 立体(Manifold で水密なメッシュを作る)+ プレビュー + STL
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { traceContours } from './contour.js';

const MANIFOLD = 'https://cdn.jsdelivr.net/npm/manifold-3d@3.2.1/';
let library;

function loadManifold() {
  library ??= (async () => {
    const { default: Module } = await import(MANIFOLD + 'manifold.js');
    const wasm = await Module({ locateFile: () => MANIFOLD + 'manifold.wasm' });
    wasm.setup();
    return wasm;
  })().catch((e) => {
    library = undefined;
    throw new Error('3D ライブラリを読み込めません。インターネット接続を確認してください。', { cause: e });
  });
  return library;
}

/**
 * mask: 線の2値画像, p: 寸法(mm), ringPos: 画素座標の {x,y} または null(自動)
 */
export async function buildModel(mask, w, h, p, ringPos) {
  const { Manifold, CrossSection } = await loadManifold();

  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) throw new Error('線がありません。②で線を描くか、認識感度を上げてください。');

  const extent = Math.max(x1 - x0 + 1, y1 - y0 + 1);
  const art = p.size - (p.useBase ? p.margin * 2 : 0) - p.thicken * 2;
  const scale = art / extent; // mm / 画素
  const cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2;
  const toMm = (x, y) => [(x - cx) * scale, (cy - y) * scale];

  const loops = traceContours(mask, w, h).map((l) => l.map(([x, y]) => toMm(x, y)));
  if (!loops.length) throw new Error('線が小さすぎます。');

  // Manifold のオブジェクトは手動で解放する
  const garbage = [];
  const keep = (o) => (garbage.push(o), o);
  try {
    let lines = keep(new CrossSection(loops, 'EvenOdd'));
    if (p.thicken > 0) lines = keep(lines.offset(p.thicken, 'Round', 2, 32));

    let outline = lines;
    let body;
    if (p.useBase) {
      const grown = keep(lines.offset(p.margin, 'Round', 2, 32));
      // 反時計回り(外周)だけを残す = 内側の穴を埋めた土台
      const outers = grown.toPolygons().filter((poly) => signedArea(poly) > 0);
      outline = keep(new CrossSection(outers, 'Positive'));
      const plate = keep(outline.extrude(p.base));
      const raised = keep(keep(lines.extrude(p.base / 2 + p.height)).translate([0, 0, p.base / 2]));
      body = keep(Manifold.union([plate, raised]));
    } else {
      body = keep(lines.extrude(p.base + p.height));
    }

    // キーホルダーのリング
    const holeR = p.hole / 2;
    const center = ringPos ? toMm(ringPos.x, ringPos.y) : autoRing(outline.toPolygons(), holeR);
    const disc = keep(keep(CrossSection.circle(holeR + p.rim, 64)).extrude(p.base));
    const ring = keep(disc.translate([center[0], center[1], 0]));
    const total = p.base + p.height;
    const drill = keep(keep(Manifold.cylinder(total + 2, holeR, holeR, 64)).translate([center[0], center[1], -1]));
    const solid = keep(keep(Manifold.union([body, ring])).subtract(drill));

    const pieces = solid.decompose();
    pieces.forEach(keep);
    const box = solid.boundingBox();
    const m = solid.getMesh();
    const mesh = {
      positions: Float32Array.from(m.vertProperties),
      indices: Uint32Array.from(m.triVerts),
    };
    return {
      mesh,
      parts: pieces.length,
      dims: [0, 1, 2].map((i) => box.max[i] - box.min[i]),
      baseZ: p.base,
    };
  } finally {
    garbage.forEach((o) => o.delete());
  }
}

function signedArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return a / 2;
}

// 上の方で、なるべく中央に近い輪郭点にリングを付ける
function autoRing(polys, holeR) {
  let best = null, score = -Infinity;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5) || 1;
      for (let k = 0; k < n; k++) {
        const x = a[0] + ((b[0] - a[0]) * k) / n, y = a[1] + ((b[1] - a[1]) * k) / n;
        const s = y - Math.abs(x) * 0.35;
        if (s > score) { score = s; best = [x, y]; }
      }
    }
  }
  return [best[0], best[1] + holeR];
}

// ---------- プレビュー ----------
let view;

function createView(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(devicePixelRatio);
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e9ebf0');
  const camera = new THREE.PerspectiveCamera(35, 1, 1, 2000);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -90, 110);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(-40, -30, 80);
  scene.add(sun);
  const grid = new THREE.GridHelper(200, 20, 0xbbbbbb, 0xd0d0d0);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -0.05;
  scene.add(grid);
  const controls = new OrbitControls(camera, renderer.domElement);
  const render = () => renderer.render(scene, camera);
  controls.addEventListener('change', render);
  new ResizeObserver(() => {
    const { clientWidth: cw, clientHeight: ch } = container;
    if (!cw || !ch) return;
    renderer.setSize(cw, ch);
    camera.aspect = cw / ch;
    camera.updateProjectionMatrix();
    render();
  }).observe(container);
  return { scene, render, mesh: null };
}

export function showModel(container, { mesh, baseZ }) {
  view ??= createView(container);
  if (view.mesh) {
    view.scene.remove(view.mesh);
    view.mesh.geometry.dispose();
    view.mesh.material.dispose();
  }
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  indexed.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  const geometry = indexed.toNonIndexed();
  indexed.dispose();
  geometry.computeVertexNormals();

  // 盛り上がった線を濃い色にする
  const pos = geometry.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const low = new THREE.Color('#ffc857'), high = new THREE.Color('#33334a');
  for (let i = 0; i < pos.count; i += 3) {
    const c = Math.max(pos.getZ(i), pos.getZ(i + 1), pos.getZ(i + 2)) > baseZ + 0.01 ? high : low;
    for (let k = 0; k < 3; k++) c.toArray(colors, (i + k) * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  view.mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true }));
  view.scene.add(view.mesh);
  view.render();
}

// ---------- STL(バイナリ)----------
export function toSTL({ positions, indices }) {
  const count = indices.length / 3;
  const view = new DataView(new ArrayBuffer(84 + count * 50));
  view.setUint32(80, count, true);
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const n = new THREE.Vector3(), edge = new THREE.Vector3();
  let o = 84;
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) v[k].fromArray(positions, indices[t * 3 + k] * 3);
    n.subVectors(v[1], v[0]).cross(edge.subVectors(v[2], v[0])).normalize();
    for (const p of [n, ...v]) {
      view.setFloat32(o, p.x, true);
      view.setFloat32(o + 4, p.y, true);
      view.setFloat32(o + 8, p.z, true);
      o += 12;
    }
    o += 2;
  }
  return view.buffer;
}
