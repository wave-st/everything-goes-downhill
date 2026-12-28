import * as THREE from 'three';
import { makeRandom, smoothstep } from '../sim/math';
import type { Obstacle, Track } from '../contracts';
import { KICKER_BACK, KICKER_SHOULDER, RUN_OUT, RUN_UP, courseYaw } from '../sim/terrain';
import { canvasTexture, merge, paint } from './shapes';

const HORIZON = 0xd3ebff;
const ROW_STEP = 2.5;
const ROWS_PER_CHUNK = 32;
/** Length of course covered by one batch of trees, so that far ones are culled. */
const PROP_CHUNK = 260;

/** Terrain columns: fine on the track and walls, coarse on the hillsides. */
const half = [2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20, 23, 27, 32, 39, 48, 60, 78];
const COLUMNS = [...half.map((u) => -u).reverse(), 0, ...half];

/** Builds everything static. The returned function keeps the sky around the camera. */
export function buildWorld(scene: THREE.Scene, track: Track): (camera: THREE.Camera) => void {
  scene.fog = new THREE.Fog(HORIZON, 130, 520);
  scene.add(new THREE.HemisphereLight(0xe4f3ff, 0x9fb8e8, 1.75));
  const sun = new THREE.DirectionalLight(0xfff0d2, 2.3);
  sun.position.set(-7, 6, -3);
  scene.add(sun);

  addTerrain(scene, track);
  addKickers(scene, track);
  addObstacles(scene, track);
  addPoles(scene, track);
  addGate(scene, track, 6, 0x2f7df6, 0xffffff);
  addGate(scene, track, track.length, 0x20242e, 0xffffff);
  return addSky(scene);
}

function addTerrain(scene: THREE.Scene, track: Track) {
  const random = makeRandom(7);
  const texture = canvasTexture(256, 256, (ctx) => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 256, 256);
    // Groomed lines running downhill, broken up so that they show motion.
    for (let i = 0; i < 260; i++) {
      ctx.fillStyle = `rgba(120,165,225,${0.05 + random() * 0.13})`;
      ctx.fillRect(Math.floor(random() * 64) * 4, random() * 256, 2, 14 + random() * 70);
    }
    for (let i = 0; i < 120; i++) {
      ctx.fillStyle = `rgba(100,150,215,${0.1 + random() * 0.2})`;
      ctx.fillRect(random() * 256, random() * 256, 3, 3);
    }
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  const material = new THREE.MeshLambertMaterial({ map: texture, vertexColors: true });

  const flat = new THREE.Color(0xffffff);
  const wall = new THREE.Color(0xc4dcfb);
  const color = new THREE.Color();
  const normal = new THREE.Vector3();
  const chunkLength = ROW_STEP * ROWS_PER_CHUNK;
  const columns = COLUMNS.length;

  const index: number[] = [];
  for (let r = 0; r < ROWS_PER_CHUNK; r++) {
    for (let c = 0; c < columns - 1; c++) {
      const a = r * columns + c;
      index.push(a, a + 1, a + columns, a + 1, a + columns + 1, a + columns);
    }
  }

  for (let start = -RUN_UP; start < track.length + RUN_OUT; start += chunkLength) {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    for (let r = 0; r <= ROWS_PER_CHUNK; r++) {
      const d = start + r * ROW_STEP;
      for (const u of COLUMNS) {
        const x = track.centerX(d) + u;
        const z = -d;
        positions.push(x, track.baseHeight(x, z), z);
        normal
          .set(track.baseHeight(x - 1, z) - track.baseHeight(x + 1, z), 2, track.baseHeight(x, z - 1) - track.baseHeight(x, z + 1))
          .normalize();
        normals.push(normal.x, normal.y, normal.z);
        const edge = smoothstep(track.halfWidth(d) - 2, track.halfWidth(d) + 9, Math.abs(u));
        color.lerpColors(flat, wall, edge);
        colors.push(color.r, color.g, color.b);
        uvs.push(u / 9, d / 22);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setIndex(index);
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    scene.add(new THREE.Mesh(g, material));
  }
}

/** Kickers get their own fine mesh, sampled from the same height function as the physics. */
function addKickers(scene: THREE.Scene, track: Track) {
  if (track.kickers.length === 0) return;
  const texture = canvasTexture(128, 256, (ctx) => {
    ctx.fillStyle = '#ff8a3d';
    ctx.fillRect(0, 0, 128, 256);
    ctx.fillStyle = '#ff5a36';
    ctx.fillRect(0, 0, 128, 26);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 17;
    for (const y of [70, 130, 190]) {
      ctx.beginPath();
      ctx.moveTo(26, y + 30);
      ctx.lineTo(64, y);
      ctx.lineTo(102, y + 30);
      ctx.stroke();
    }
  });
  texture.anisotropy = 4;

  const steps = 14;
  const geometries = track.kickers.map((k) => {
    const width = k.halfWidth + KICKER_SHOULDER;
    const across = [-width, -k.halfWidth, -k.halfWidth / 2, 0, k.halfWidth / 2, k.halfWidth, width];
    const along: number[] = [];
    for (let i = 0; i <= steps; i++) along.push(-k.length + (k.length * i) / steps);
    along.push(KICKER_BACK - 0.01);
    const positions: number[] = [];
    const uvs: number[] = [];
    const index: number[] = [];
    along.forEach((a, r) => {
      across.forEach((s, c) => {
        const x = k.x + a * k.dirX - s * k.dirZ;
        const z = k.z + a * k.dirZ + s * k.dirX;
        // The front edge sinks in slightly so that it meets the snow without a gap.
        positions.push(x, track.height(x, z) + (r === 0 ? -0.05 : 0.03), z);
        uvs.push((s / width + 1) / 2, Math.min(1, 1 + a / k.length));
        if (r > 0 && c > 0) {
          const i = r * across.length + c;
          const below = i - across.length;
          index.push(below - 1, below, i - 1, below, i, i - 1);
        }
      });
    });
    const g = new THREE.BufferGeometry();
    g.setIndex(index);
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.computeVertexNormals();
    return g;
  });
  scene.add(new THREE.Mesh(merge(geometries), new THREE.MeshLambertMaterial({ map: texture })));
}

function treeGeometry() {
  const parts = [paint(new THREE.CylinderGeometry(0.16, 0.22, 0.9, 5).translate(0, 0.35, 0), 0x7a4a2c)];
  const layers = [
    { y: 1.35, r: 1.25, h: 1.7, green: 0x1f8a63 },
    { y: 2.3, r: 1.0, h: 1.5, green: 0x27a070 },
    { y: 3.2, r: 0.7, h: 1.3, green: 0x33b57d },
  ];
  for (const { y, r, h, green } of layers) {
    parts.push(paint(new THREE.ConeGeometry(r, h, 7).translate(0, y, 0), green));
    parts.push(paint(new THREE.ConeGeometry(r * 0.56, h * 0.53, 7).translate(0, y + h * 0.26, 0), 0xffffff));
  }
  return merge(parts);
}

function rockGeometry() {
  const rock = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.75, 0.9);
  const snow = new THREE.IcosahedronGeometry(0.72, 0).scale(1, 0.5, 0.9).translate(0, 0.5, 0);
  return merge([paint(rock, 0x6f7d95), paint(snow, 0xffffff)]);
}

function addObstacles(scene: THREE.Scene, track: Track) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const geometry = { tree: treeGeometry(), rock: rockGeometry() };
  const groups = new Map<string, Obstacle[]>();
  for (const o of track.obstacles) {
    const key = `${o.kind}${Math.floor(-o.z / PROP_CHUNK)}`;
    const group = groups.get(key);
    if (group) group.push(o);
    else groups.set(key, [o]);
  }
  const m = new THREE.Object3D();
  for (const group of groups.values()) {
    const mesh = new THREE.InstancedMesh(geometry[group[0].kind], material, group.length);
    group.forEach((o, i) => {
      m.position.set(o.x, o.y - 0.15, o.z);
      m.rotation.y = o.turn;
      m.scale.setScalar(o.scale);
      m.updateMatrix();
      mesh.setMatrixAt(i, m.matrix);
    });
    scene.add(mesh);
  }
}

/** Coloured track markers: they show the edge, and make speed visible. */
function addPoles(scene: THREE.Scene, track: Track) {
  const geometry = merge([
    paint(new THREE.CylinderGeometry(0.07, 0.07, 1.7, 5).translate(0, 0.75, 0), 0xffffff),
    paint(new THREE.BoxGeometry(0.7, 0.45, 0.06).translate(0.35, 1.35, 0), 0xffffff),
  ]);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const orange = new THREE.Color(0xff5a36);
  const blue = new THREE.Color(0x2f7df6);
  const m = new THREE.Matrix4();
  for (let start = 0; start < track.length; start += PROP_CHUNK) {
    const spots: [number, number][] = [];
    for (let d = start; d < Math.min(start + PROP_CHUNK, track.length); d += 20) spots.push([d, -1], [d, 1]);
    const mesh = new THREE.InstancedMesh(geometry, material, spots.length);
    spots.forEach(([d, side], i) => {
      const x = track.centerX(d) + side * (track.halfWidth(d) + 1.5);
      m.makeRotationY(-courseYaw(track, d) + (side < 0 ? Math.PI : 0)).setPosition(x, track.baseHeight(x, -d), -d);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, side < 0 ? orange : blue);
    });
    scene.add(mesh);
  }
}

function addGate(scene: THREE.Scene, track: Track, d: number, a: number, b: number) {
  const width = track.halfWidth(d) * 2;
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    parts.push(paint(new THREE.CylinderGeometry(0.25, 0.25, 9, 6).translate((side * width) / 2, 3.5, 0), 0xff5a36));
  }
  const squares = 16;
  const size = width / squares;
  for (let i = 0; i < squares; i++) {
    for (let j = 0; j < 2; j++) {
      const box = new THREE.BoxGeometry(size, 0.9, 0.15);
      parts.push(paint(box.translate((i + 0.5) * size - width / 2, 6.6 + j * 0.9, 0), (i + j) % 2 ? a : b));
    }
  }
  const gate = new THREE.Mesh(merge(parts), new THREE.MeshLambertMaterial({ vertexColors: true }));
  gate.position.set(track.centerX(d), track.baseHeight(track.centerX(d), -d), -d);
  gate.rotation.y = -courseYaw(track, d);
  scene.add(gate);
}

function addSky(scene: THREE.Scene) {
  const sky = new THREE.Group();

  const dome = new THREE.SphereGeometry(800, 12, 16);
  const position = dome.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const low = new THREE.Color(HORIZON);
  const high = new THREE.Color(0x3f9bf0);
  const c = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    c.lerpColors(low, high, smoothstep(-0.05, 0.6, position.getY(i) / 800)).toArray(colors, i * 3);
  }
  dome.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  sky.add(new THREE.Mesh(dome, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false })));

  // Far peaks. Their feet fade into the horizon, so they need no ground to stand on.
  const random = makeRandom(3);
  const peaks: THREE.BufferGeometry[] = [];
  const blue = new THREE.Color(0x86b2e6);
  const white = new THREE.Color(0xffffff);
  for (let i = 0; i < 22; i++) {
    const angle = (i / 22) * Math.PI * 2 + random() * 0.18;
    const tall = 150 + random() * 130;
    const cone = new THREE.ConeGeometry(110 + random() * 70, tall, 5, 6).rotateY(i);
    const peak = paint(cone, blue);
    const p = peak.getAttribute('position');
    const tint = peak.getAttribute('color');
    for (let v = 0; v < p.count; v++) {
      const up = p.getY(v) / tall + 0.5;
      // One side of every peak catches the sun.
      const lit = 1 + 0.12 * Math.sin(Math.atan2(p.getZ(v), p.getX(v)) + 2);
      c.lerpColors(low, blue, smoothstep(0.1, 0.6, up)).lerp(white, smoothstep(0.6, 0.72, up)).multiplyScalar(lit);
      tint.setXYZ(v, Math.min(c.r, 1), Math.min(c.g, 1), Math.min(c.b, 1));
    }
    peaks.push(peak.translate(Math.sin(angle) * 690, tall / 2 - 150, Math.cos(angle) * 690));
  }
  sky.add(new THREE.Mesh(merge(peaks), new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })));
  scene.add(sky);
  return (camera: THREE.Camera) => sky.position.copy(camera.position);
}
