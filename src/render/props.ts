import * as THREE from 'three';
import type { Kicker, Track } from '../contracts';
import { isInLane } from '../sim/avalanche';
import { ravineAt } from '../sim/ravine';
import { makeRandom, smoothstep } from '../sim/math';
import { type Obstacle, obstaclesBetween } from '../sim/obstacles';
import { KICKER_BACK, KICKER_SHOULDER, RUN_OUT, RUN_UP, courseYaw } from '../sim/terrain';
import { noise } from './noise';
import { WILD, hillHeight } from './snow';
import { canvasTexture, merge, paint } from './shapes';
import { type Scenery, Strip, type Work } from './streaming';

/** Length of course covered by one batch of props, so that far ones are culled. */
const PROP_CHUNK = 115;
/** Trees further away than this are drawn with a simple shape. */
const DETAIL = 40;
export const FLAG_CHUNK = 270;
const FOREST_CHUNK = 270;
const KICKER_CHUNK = 300;

const CORAL = 0xff5638;
const BLUE = 0x2470ee;
const CREAM = 0xfff6e8;
const NAVY = 0x22315c;
const SUNNY = 0xffc42b;

/** Everything that stands on the snow, in strips along the course. */
export function addProps(scene: THREE.Scene, track: Track): Scenery[] {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  addGates(scene, track);
  return [
    addObstacles(scene, track, material), addForest(scene, track, material), addFlags(scene, track), addKickers(scene, track),
  ];
}

/** Where a piece of the course has its own origin, so that its numbers stay small and exact. */
function moveTo(object: THREE.Object3D, track: Track, from: number) {
  const x = track.centerX(from);
  object.position.set(x, track.baseHeight(x, -from), -from);
}

/** Tells three.js that an instanced mesh got other contents. */
function refilled(mesh: THREE.InstancedMesh, count: number) {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

/** Colours a geometry from its vertices; `shade` gets the position and returns a brightness. */
function shaded(g: THREE.BufferGeometry, color: number, shade: (x: number, y: number, z: number) => number) {
  const out = paint(g, color);
  const p = out.getAttribute('position');
  const c = out.getAttribute('color');
  for (let i = 0; i < p.count; i++) {
    const s = shade(p.getX(i), p.getY(i), p.getZ(i));
    c.setXYZ(i, c.getX(i) * s, c.getY(i) * s, c.getZ(i) * s);
  }
  return out;
}

/** Rings of points joined into a surface, bottom to top. Facets stay crisp. */
function rings(list: THREE.Vector3[][]): THREE.BufferGeometry {
  const positions: number[] = [];
  const push = (...points: THREE.Vector3[]) => points.forEach((p) => positions.push(p.x, p.y, p.z));
  for (let r = 1; r < list.length; r++) {
    const [a, b] = [list[r - 1], list[r]];
    for (let s = 0; s < a.length; s++) {
      const t = (s + 1) % a.length;
      if (a[s].distanceToSquared(a[t]) > 1e-8) push(a[s], a[t], b[s]);
      if (b[s].distanceToSquared(b[t]) > 1e-8) push(a[t], b[t], b[s]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return g;
}

const ring = (sides: number, y: (i: number) => number, r: (i: number) => number, turn = 0) =>
  Array.from({ length: sides }, (_, i) => {
    const a = ((i + turn) / sides) * Math.PI * 2;
    return new THREE.Vector3(Math.sin(a) * r(i), y(i), Math.cos(a) * r(i));
  });

interface TreeStyle {
  tiers: number;
  height: number;
  radius: number;
  /** Share of every branch layer that lies under snow. */
  snow: number;
  greens: [number, number];
  seed: number;
  /** Sideways lean of the tip, in metres. */
  bow: number;
}

/** All kinds stay inside the size that the collision rules assume: about 1.25 wide and 3.9 tall. */
const TREES: TreeStyle[] = [
  { tiers: 5, height: 3.95, radius: 1.2, snow: 0.62, greens: [0x17614f, 0x2f9a72], seed: 1, bow: 0.05 },
  { tiers: 4, height: 3.7, radius: 1.32, snow: 0.86, greens: [0x1a5a55, 0x2c8f77], seed: 2, bow: 0.16 },
  { tiers: 6, height: 4.15, radius: 0.98, snow: 0.45, greens: [0x1d6a4c, 0x45a866], seed: 3, bow: 0 },
];

function treeGeometry(style: TreeStyle): THREE.BufferGeometry {
  const random = makeRandom(style.seed);
  const { tiers, height, radius } = style;
  const parts = [shaded(new THREE.CylinderGeometry(0.13, 0.2, 1, 6, 1, true).translate(0, 0.35, 0), 0x6b4532, (_, y) => 0.6 + y * 0.2)];
  const [low, high] = style.greens.map((c) => new THREE.Color(c));
  const foot = 0.62;
  const sides = 10;
  for (let t = 0; t < tiers; t++) {
    const k = t / (tiers - 1);
    const y0 = foot + (height - foot) * ((t * 0.86) / tiers) ;
    const tall = ((height - foot) / tiers) * (1.75 - k * 0.35);
    const r0 = radius * (1 - k * 0.72) * (0.94 + random() * 0.12);
    const turn = random() * 6;
    const tip = Array.from({ length: sides }, (_, i) => (i % 2 ? 0.74 : 1) * (0.92 + random() * 0.16));
    const droop = Array.from({ length: sides }, (_, i) => (i % 2 ? 0.16 : 0) + random() * 0.07);
    const lean = (y: number) => style.bow * (y / height) ** 2;
    const place = (g: THREE.BufferGeometry) => {
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + lean(p.getY(i)));
      return g;
    };
    const green = low.clone().lerp(high, 0.25 + k * 0.75).getHex();
    parts.push(place(shaded(
      rings([
        ring(sides, () => y0 + 0.16, () => 0.1, turn),
        ring(sides, (i) => y0 + droop[i], (i) => r0 * tip[i], turn),
        ring(sides, () => y0 + tall * 0.45, () => r0 * 0.52, turn),
        ring(sides, () => y0 + tall, () => 0, turn),
      ]),
      green,
      (x, y, z) => 0.5 + 0.62 * Math.min(1, Math.hypot(x, z) / r0) - (y < y0 + 0.17 && Math.hypot(x, z) < 0.2 ? 0.2 : 0),
    )));
    // A thick blanket of snow with a scalloped edge, lying on the branches.
    const cover = style.snow;
    const edge = (i: number) => 0.1 + cover * (i % 2 ? 0.66 : 0.94) * (0.9 + tip[i] * 0.1);
    const onBranch = (i: number, share: number) => {
      // Height of the branch surface at this share of its length, from tip to stem.
      const s = share * tip[i];
      return s > 0.52
        ? y0 + droop[i] + ((tall * 0.45 - droop[i]) * (tip[i] - s)) / Math.max(0.1, tip[i] - 0.52)
        : y0 + tall * (0.45 + 0.55 * (1 - s / 0.52));
    };
    parts.push(place(shaded(
      rings([
        ring(sides, (i) => onBranch(i, edge(i)) - 0.02, (i) => r0 * tip[i] * edge(i), turn),
        ring(sides, (i) => onBranch(i, edge(i)) + 0.085, (i) => r0 * tip[i] * edge(i) * 0.97, turn),
        ring(sides, () => y0 + tall * 0.56, () => r0 * 0.46, turn),
        ring(sides, () => y0 + tall + 0.07, () => 0, turn),
      ]),
      0xf6faff,
      (x, y, z) => (y < y0 + tall * 0.3 ? 0.94 : 1) - 0.06 * (1 - Math.min(1, Math.hypot(x, z) / r0)),
    )));
  }
  return merge(parts);
}

/** The same outline in a few triangles, for the distance. */
function farTreeGeometry(style: TreeStyle, layers = 3, sides = 6): THREE.BufferGeometry {
  const { height, radius, snow } = style;
  const parts: THREE.BufferGeometry[] = [];
  const green = new THREE.Color(style.greens[0]).lerp(new THREE.Color(style.greens[1]), 0.45);
  const white = green.clone().lerp(new THREE.Color(0xf6faff), 0.35 + snow * 0.6);
  for (let t = 0; t < layers; t++) {
    const k = t / layers;
    const y0 = 0.62 + (height - 0.62) * k * 0.84;
    const band = ((height - 0.62) * 0.48) / layers;
    const r = radius * (1 - k * 0.72) * 0.94;
    // Bare tips, then snow on the branches. The next layer starts inside this one.
    const cone = (r0: number, r1: number, up: number, color: THREE.Color) =>
      parts.push(paint(new THREE.CylinderGeometry(r1, r0, band, sides, 1, true).translate(0, y0 + band * (up + 0.5), 0), color));
    cone(r, r * 0.67, 0, green);
    cone(r * 0.67, r * 0.33, 1, white);
    if (t === layers - 1) parts.push(paint(new THREE.ConeGeometry(r * 0.33, band, sides, 1, true).translate(0, y0 + band * 2.5, 0), white));
  }
  return merge(parts);
}

function rockGeometry(detail: number): THREE.BufferGeometry {
  // Reaches the full collision circle (0.9) and height (0.8).
  const shape = (x: number, y: number, z: number, grow: number) => {
    const bump = 0.8 + 0.34 * noise(x * 1.7 + 9, z * 1.7 + y * 2.1 + 4);
    return new THREE.Vector3(x * 1.0 * bump * grow, y * 0.84 * bump * grow, z * 0.94 * bump * grow);
  };
  const warp = (g: THREE.BufferGeometry, change: (x: number, y: number, z: number) => THREE.Vector3) => {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const v = change(p.getX(i), p.getY(i), p.getZ(i));
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return g;
  };
  const stone = warp(new THREE.IcosahedronGeometry(1, detail), (x, y, z) => shape(x, y, z, 1));
  // Mostly bare and dark: a rock has to stand out against the snow from far away.
  // A smooth cap of snow that follows the stone and ends in a soft lip.
  const cap = warp(new THREE.SphereGeometry(1, 6 + detail * 8, 2 + detail * 3, 0, Math.PI * 2, 0, Math.PI * 0.27), (x, y, z) => {
    const rim = smoothstep(0.82, 0.68, y);
    const v = shape(x, y, z, 1.09 - rim * 0.12);
    v.y += 0.03 - rim * 0.1 * (0.5 + 0.5 * Math.sin(Math.atan2(z, x) * 3 + 1));
    return v;
  });
  return merge([
    shaded(stone, 0x5d6488, (_, y) => 0.7 + 0.4 * smoothstep(-0.2, 0.7, y)),
    shaded(cap, 0xf8fbff, () => 1),
  ]);
}

function addObstacles(scene: THREE.Scene, track: Track, material: THREE.Material): Scenery {
  const trees = TREES.map((style) => ({ near: treeGeometry(style), far: farTreeGeometry(style) }));
  const kinds = [...trees, { near: rockGeometry(1), far: rockGeometry(0) }];
  // The kind follows from the position, so that the order of the list does not matter.
  const kindOf = (o: Obstacle) => (
    o.kind === 'rock' ? TREES.length : Math.floor(noise(o.x / 9, o.z / 9) * 3.6 + o.scale) % TREES.length
  );
  const start = Math.floor(-RUN_UP / PROP_CHUNK) * PROP_CHUNK;
  const pieces = Math.ceil((track.length + RUN_OUT - start) / PROP_CHUNK) + 1;
  // Room for the fullest piece of the course.
  const counts = kinds.map(() => new Uint16Array(pieces));
  for (const o of track.obstacles) counts[kindOf(o)][Math.floor((-o.z - start) / PROP_CHUNK)]++;
  const most = counts.map((list) => Math.max(1, ...list));

  const m = new THREE.Object3D();
  const color = new THREE.Color();
  return new Strip({
    span: PROP_CHUNK,
    start,
    pieces,
    make: () => kinds.map(({ near, far }, kind) => {
      const mesh = new THREE.InstancedMesh(near, material, most[kind]);
      mesh.setColorAt(0, color.set(0xffffff));
      mesh.userData.shapes = [near, far];
      scene.add(mesh);
      return mesh;
    }),
    *fill(meshes, from): Work {
      const near = obstaclesBetween(track, from, from + PROP_CHUNK);
      for (let kind = 0; kind < meshes.length; kind++) {
        const mesh = meshes[kind];
        moveTo(mesh, track, from);
        let count = 0;
        for (const o of near) {
          if (kindOf(o) !== kind) continue;
          m.position.set(o.x, o.y - 0.15, o.z).sub(mesh.position);
          m.rotation.y = o.turn;
          m.scale.setScalar(o.scale);
          m.updateMatrix();
          mesh.setMatrixAt(count, m.matrix);
          // Small differences in tone keep a forest from looking stamped.
          const tone = noise(o.x * 3.1, o.z * 3.7);
          mesh.setColorAt(count++, color.setRGB(0.88 + tone * 0.14, 0.92 + tone * 0.08, 1 - tone * 0.05));
        }
        refilled(mesh, count);
      }
    },
    show: (meshes, visible, ahead) => {
      for (let kind = 0; kind < meshes.length; kind++) {
        meshes[kind].visible = visible && meshes[kind].count > 0;
        meshes[kind].geometry = ahead > DETAIL ? kinds[kind].far : kinds[kind].near;
      }
    },
  });
}

/** Distant trees on the hilltops, where nobody can go. They close the view and hide the end of the hills. */
function addForest(scene: THREE.Scene, track: Track, material: THREE.Material): Scenery {
  const geometry = farTreeGeometry(TREES[2], 2, 5);
  const random = makeRandom(77);
  const span = FOREST_CHUNK;
  // Distance, offset beyond the edge (the sign is the side), turn and scale of every tree.
  const spots: Float32Array[] = [];
  for (let start = 0; start < track.length + RUN_OUT; start += span) {
    const list: number[] = [];
    for (let i = 0; i < span; i++) {
      const d = start + random() * span;
      const side = i % 2 ? 1 : -1;
      const beyond = 1 + random() * 22;
      // In groves, with clearings between them.
      if (noise(d / 27, side * 9 + beyond / 30) < 0.52) continue;
      list.push(d, side * beyond, random() * 6, 1 + random() * 0.9);
    }
    spots.push(new Float32Array(list));
  }
  const most = Math.max(...spots.map((list) => list.length / 4));
  const m = new THREE.Object3D();
  return new Strip({
    span,
    start: 0,
    pieces: spots.length,
    make: () => {
      const mesh = new THREE.InstancedMesh(geometry, material, most);
      scene.add(mesh);
      return mesh;
    },
    *fill(mesh, from): Work {
      moveTo(mesh, track, from);
      const list = spots[Math.round(from / span)];
      const count = list.length / 4;
      for (let i = 0; i < count; i++) {
        const d = list[i * 4];
        const beyond = Math.abs(list[i * 4 + 1]);
        const x = track.centerX(d) + Math.sign(list[i * 4 + 1]) * (track.halfWidth(d) + WILD + beyond);
        m.position.set(x, hillHeight(track, x, d, beyond) - 0.4, -d).sub(mesh.position);
        m.rotation.y = list[i * 4 + 2];
        m.scale.setScalar(list[i * 4 + 3]);
        m.updateMatrix();
        mesh.setMatrixAt(i, m.matrix);
        if (i % 50 === 49) yield;
      }
      refilled(mesh, count);
    },
    show: (mesh, visible) => void (mesh.visible = visible),
  });
}

/** Coloured track markers: they show the edge, and make speed visible. */
function addFlags(scene: THREE.Scene, track: Track): Scenery {
  // A swallow-tailed cloth with a wave in it.
  const cloth = new THREE.PlaneGeometry(0.95, 0.55, 5, 2).toNonIndexed();
  const p = cloth.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const t = p.getX(i) / 0.95 + 0.5;
    const notch = t > 0.99 && Math.abs(p.getY(i)) < 0.01 ? 0.2 : 0;
    p.setXYZ(i, t * 0.95 - notch, p.getY(i) * (1 - t * 0.12) + 1.55 - t * 0.05, Math.sin(t * 5.5) * 0.07 * t);
  }
  cloth.computeVertexNormals();
  const geometry = merge([
    paint(new THREE.CylinderGeometry(0.045, 0.055, 2.05, 6).translate(0, 0.85, 0), 0xffffff),
    paint(new THREE.SphereGeometry(0.08, 6, 4).translate(0, 1.9, 0), 0xffffff),
    paint(cloth, 0xffffff),
  ]);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const coral = new THREE.Color(CORAL);
  const blue = new THREE.Color(BLUE);
  const m = new THREE.Matrix4();
  return new Strip({
    span: FLAG_CHUNK,
    start: 0,
    pieces: Math.ceil(track.length / FLAG_CHUNK),
    make: () => {
      const mesh = new THREE.InstancedMesh(geometry, material, Math.ceil(FLAG_CHUNK / 10) * 2);
      mesh.setColorAt(0, coral);
      scene.add(mesh);
      return mesh;
    },
    *fill(mesh, from): Work {
      moveTo(mesh, track, from);
      const { x: x0, y: y0, z: z0 } = mesh.position;
      let count = 0;
      for (let d = from; d < Math.min(from + FLAG_CHUNK, track.length); d += 10) {
        // Along a ridge there are twice as many, right on the edge.
        const isRidge = ravineAt(track, d) !== null;
        if (!isRidge && (d - from) % 20 !== 0) continue;
        const beside = track.halfWidth(d) + (isRidge ? 0.2 : 1.5);
        for (const side of [-1, 1]) {
          // Snowballs would run it over.
          if (isInLane(track.avalanches, d, side * beside, 0.6)) continue;
          const x = track.centerX(d) + side * beside;
          m.makeRotationY(-courseYaw(track, d) + (side < 0 ? Math.PI : 0))
            .setPosition(x - x0, track.baseHeight(x, -d) - y0, -d - z0);
          mesh.setMatrixAt(count, m);
          mesh.setColorAt(count++, side < 0 ? coral : blue);
        }
      }
      refilled(mesh, count);
    },
    show: (mesh, visible) => void (mesh.visible = visible),
  });
}

/** Kickers get their own fine mesh, sampled from the same height function as the physics. */
function addKickers(scene: THREE.Scene, track: Track): Scenery {
  // Left three quarters: the painted deck, lip at the top. Right quarter: cut snow for the sides.
  const texture = canvasTexture(256, 256, (ctx) => {
    const random = makeRandom(4);
    const deck = ctx.createLinearGradient(0, 0, 0, 256);
    deck.addColorStop(0, '#ff4b2e');
    deck.addColorStop(1, '#ff9a3c');
    ctx.fillStyle = deck;
    ctx.fillRect(0, 0, 192, 256);
    ctx.strokeStyle = '#fffaf0';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = 21;
    for (const y of [54, 114, 174]) {
      ctx.beginPath();
      ctx.moveTo(38, y + 40);
      ctx.lineTo(96, y);
      ctx.lineTo(154, y + 40);
      ctx.stroke();
    }
    ctx.fillStyle = '#fffaf0';
    ctx.fillRect(0, 0, 7, 256);
    ctx.fillRect(185, 0, 7, 256);
    // Snow blown over the start, so that the paint does not begin with a hard line.
    for (let x = 0; x < 192; x += 2) {
      const drift = 14 + 26 * noise(x / 21, 1) + 10 * noise(x / 6, 4);
      const fade = ctx.createLinearGradient(0, 256 - drift * 1.5, 0, 256 - drift * 0.45);
      fade.addColorStop(0, 'rgba(238,245,255,0)');
      fade.addColorStop(1, 'rgba(238,245,255,1)');
      ctx.fillStyle = fade;
      ctx.fillRect(x, 256 - drift * 1.5, 2, drift * 1.5);
    }
    // The lip: a striped warning edge.
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = i % 2 ? '#22315c' : '#fffaf0';
      ctx.fillRect(i * 16, 0, 16, 15);
    }
    // Packed snow, lighter towards the outer edge, where it runs out into the piste.
    const packed = ctx.createLinearGradient(196, 0, 250, 0);
    packed.addColorStop(0, '#e3edff');
    packed.addColorStop(1, '#ffffff');
    ctx.fillStyle = packed;
    ctx.fillRect(192, 0, 64, 256);
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(120,160,220,${0.06 + random() * 0.14})`;
      ctx.fillRect(194 + random() * 22, random() * 256, 6 + random() * 12, 2 + random() * 3);
    }
  });
  texture.anisotropy = 8;

  const steps = 16;
  /** Positions are measured from `origin`. */
  const kickerGeometry = (k: Kicker, origin: THREE.Vector3): THREE.BufferGeometry => {
    const geometries: THREE.BufferGeometry[] = [];
    const wide = k.halfWidth;
    const along: number[] = [];
    for (let i = 0; i <= steps; i++) along.push(-k.length + (k.length * i) / steps);
    const strip = (across: number[], rows: number[], lift: number, uv: (s: number, a: number) => [number, number]) => {
      const positions: number[] = [];
      const uvs: number[] = [];
      const index: number[] = [];
      rows.forEach((a, r) => {
        across.forEach((s, c) => {
          const x = k.x + a * k.dirX - s * k.dirZ;
          const z = k.z + a * k.dirZ + s * k.dirX;
          // Outer edges sink in slightly so that they meet the snow without a gap.
          const outside = a === -k.length || Math.abs(s) > wide + 1 || a > KICKER_BACK - 0.05;
          positions.push(x - origin.x, track.height(x, z) + (outside ? -0.06 : lift) - origin.y, z - origin.z);
          uvs.push(...uv(s, a));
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
      geometries.push(g);
    };
    const snowUv = (s: number, a: number): [number, number] => [0.8 + ((Math.abs(s) - wide) / KICKER_SHOULDER) * 0.16, -a / 6];
    const edge = wide + KICKER_SHOULDER;
    // The nose of the ramp blends into the snow, the deck starts just above it.
    strip([-wide, -wide * 0.6, -wide * 0.2, wide * 0.2, wide * 0.6, wide], along, 0.04, (s, a) => [
      ((s / wide + 1) / 2) * 0.74 + 0.004, 0.004 + 0.992 * (1 + a / k.length),
    ]);
    strip([-edge, -wide - 0.12, -wide], along, 0.07, snowUv);
    strip([wide, wide + 0.12, edge], along, 0.07, snowUv);
    strip([-edge, -wide, wide, edge], [0, KICKER_BACK - 0.01], 0.04, (_, a) => [0.85, a]);
    return merge(geometries);
  };

  const ramp = new THREE.MeshLambertMaterial({ map: texture });
  const cloth = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  return new Strip({
    span: KICKER_CHUNK,
    start: 0,
    pieces: Math.ceil(track.length / KICKER_CHUNK),
    make: () => [ramp, cloth].map((material) => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
      scene.add(mesh);
      return mesh;
    }),
    // Kickers are few, so these two get new shapes instead of changed ones.
    *fill(meshes, from): Work {
      for (const mesh of meshes) {
        moveTo(mesh, track, from);
        mesh.userData.empty = true;
      }
      // The ramp starts well before the lip, so a kicker belongs to where its ramp starts.
      const here = track.kickers.filter((k) => k.d - 20 >= from && k.d - 20 < from + KICKER_CHUNK);
      if (here.length === 0) return;
      const parts: THREE.BufferGeometry[][] = [[], []];
      for (const k of here) {
        parts[0].push(kickerGeometry(k, meshes[0].position));
        parts[1].push(featherFlags(track, k, meshes[1].position));
        yield;
      }
      meshes.forEach((mesh, i) => {
        mesh.geometry.dispose();
        mesh.geometry = merge(parts[i]);
        mesh.userData.empty = false;
      });
    },
    show: (meshes, visible) => {
      for (const mesh of meshes) mesh.visible = visible && !mesh.userData.empty;
    },
  });
}

/** Tall curved banners beside every lip: the first thing one sees of a jump. */
function featherFlags(track: Track, k: Kicker, origin: THREE.Vector3): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const s = side * (k.halfWidth + KICKER_SHOULDER + 0.35);
    const x = k.x - s * k.dirZ;
    const z = k.z + s * k.dirX;
    const tall = 3 + k.height * 0.55;
    const positions: number[] = [];
    const colors: number[] = [];
    const index: number[] = [];
    const rows = 9;
    const palette = [new THREE.Color(SUNNY), new THREE.Color(NAVY)];
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      // The pole bends over at the top, and the cloth fills the curve.
      const y = 0.7 + t * (tall - 0.7);
      const bow = 0.55 * smoothstep(0.55, 1, t) * t;
      const cloth = 0.8 * Math.sin(Math.PI * Math.min(1, 0.22 + t * 0.7));
      const band = r === 4 || r === 5 ? palette[1] : palette[0];
      for (const c of [0, 1, 2]) {
        positions.push(side * (bow + (c / 2) * cloth), y - (c / 2) * 0.12, Math.sin(t * 5 + c) * 0.05 * c);
        // Unlit, so that they glow against the snow. The folds are painted on.
        const fold = 0.88 + 0.14 * Math.sin(t * 5 + c);
        colors.push(band.r * fold, band.g * fold, band.b * fold);
        if (r > 0 && c > 0) {
          const i = r * 3 + c;
          index.push(i - 4, i - 3, i - 1, i - 3, i, i - 1);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(index);
    const cloth = g.toNonIndexed();
    cloth.computeVertexNormals();
    const banner = merge([
      cloth, paint(new THREE.CylinderGeometry(0.03, 0.045, tall * 0.8, 5).translate(0, tall * 0.4 - 0.3, 0), NAVY),
    ]);
    parts.push(banner.rotateY(Math.atan2(-k.dirX, -k.dirZ)).translate(x - origin.x, track.height(x, z) - origin.y, z - origin.z));
  }
  return merge(parts);
}

const START = 6;

function addGates(scene: THREE.Scene, track: Track) {
  // Lettering for both gates, and a plain white patch for everything painted by vertex.
  const texture = canvasTexture(512, 256, (ctx) => {
    const banner = (y: number, back: string, text: string) => {
      ctx.fillStyle = back;
      ctx.fillRect(0, y, 512, 96);
      ctx.fillStyle = '#fff6e8';
      ctx.font = 'italic 900 78px system-ui, Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.letterSpacing = '10px';
      ctx.fillText(text, 256, y + 53, 330);
    };
    banner(0, '#2470ee', 'START');
    banner(96, '#22315c', 'FINISH');
    // Checks at both ends of the finish banner, stripes on the start.
    for (const x0 of [0, 432]) {
      for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 6; j++) {
          ctx.fillStyle = (i + j) % 2 ? '#fff6e8' : '#22315c';
          ctx.fillRect(x0 + i * 16, 96 + j * 16, 16, 16);
        }
      }
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = '#ffc42b';
        ctx.beginPath();
        const x = x0 + 12 + i * 22;
        ctx.moveTo(x, 22); ctx.lineTo(x + 10, 22); ctx.lineTo(x + 24, 48); ctx.lineTo(x + 10, 74); ctx.lineTo(x, 74);
        ctx.lineTo(x + 14, 48);
        ctx.fill();
      }
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 192, 512, 64);
  });
  texture.anisotropy = 4;
  const material = new THREE.MeshLambertMaterial({ map: texture, vertexColors: true });
  for (const [d, finish] of [[START, false], [track.length, true]] as const) {
    const gate = new THREE.Mesh(gateGeometry(track, d, finish), material);
    gate.position.set(track.centerX(d), track.baseHeight(track.centerX(d), -d), -d);
    gate.rotation.y = -courseYaw(track, d);
    scene.add(gate);
  }
}

function gateGeometry(track: Track, d: number, finish: boolean): THREE.BufferGeometry {
  const reach = track.halfWidth(d) + 0.6;
  const middle = track.centerX(d);
  const yaw = courseYaw(track, d);
  const parts: THREE.BufferGeometry[] = [];
  /** Adds a part; without its own picture it uses the white patch of the texture. */
  const add = (g: THREE.BufferGeometry, color: number, uv?: (x: number, y: number) => [number, number]) => {
    const out = paint(g, color);
    const p = out.getAttribute('position');
    const uvs = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) uvs.set(uv ? uv(p.getX(i), p.getY(i)) : [0.5, 0.1], i * 2);
    out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    parts.push(out);
  };
  /** Height of the snow next to the gate, seen from the gate. */
  const ground = (x: number, z: number) => {
    const wx = middle + x * Math.cos(yaw) - z * Math.sin(yaw);
    const wz = -d + x * Math.sin(yaw) + z * Math.cos(yaw);
    return track.baseHeight(wx, wz) - track.baseHeight(middle, -d);
  };

  // A fat inflatable arch in coloured segments, like at a village race.
  const colors = finish ? [CORAL, CREAM] : [BLUE, CREAM];
  const tall = 9.4;
  const fat = 0.72;
  const segments = 15;
  const spine = (t: number) => {
    const a = Math.PI * t;
    // A rounded rectangle rather than a half circle, so that the way through is wide.
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const k = (Math.abs(c) ** 4 + Math.abs(s) ** 4) ** -0.25;
    return new THREE.Vector3(-c * k * reach, s * k * tall - 0.8, 0);
  };
  for (let i = 0; i < segments; i++) {
    const at = [0, 0.12, 0.5, 0.88, 1].map((t) => spine((i + t) / segments));
    const puff = [0.86, 0.97, 1, 0.97, 0.86];
    const loop = at.map((p, j) => {
      const ahead = spine(Math.min(1, (i + 0.5) / segments + 0.02)).sub(spine(Math.max(0, (i + 0.5) / segments - 0.02)));
      const out = new THREE.Vector3(-ahead.y, ahead.x, 0).normalize();
      return Array.from({ length: 10 }, (_, s) => {
        const a = (s / 10) * Math.PI * 2;
        return p.clone().addScaledVector(out, Math.cos(a) * fat * puff[j]).add(new THREE.Vector3(0, 0, Math.sin(a) * fat * puff[j]));
      });
    });
    add(rings(loop), colors[i % 2]);
  }

  // The lettered banner hangs in the arch and reads from the uphill side.
  // The start is seen from close by, where a phone held upright shows little of its width.
  const [w, h, y] = finish ? [15, 2.05, 6.35] : [10.5, 1.45, 7];
  const v0 = finish ? 1 - 192 / 256 : 1 - 96 / 256;
  add(
    new THREE.PlaneGeometry(w, h, 14, 1).translate(0, y, 0.35), 0xffffff,
    (x, py) => [x / w + 0.5, v0 + ((py - y) / h + 0.5) * (96 / 256)],
  );
  add(new THREE.BoxGeometry(w + 0.3, 0.16, 0.2).translate(0, y + h / 2, 0.3), NAVY);
  add(new THREE.BoxGeometry(w + 0.3, 0.16, 0.2).translate(0, y - h / 2, 0.3), NAVY);
  for (const x of [-w / 2 + 0.6, 0, w / 2 - 0.6]) {
    add(new THREE.CylinderGeometry(0.035, 0.035, 1.2, 4).translate(x, y + h / 2 + 0.55, 0.3), NAVY);
  }

  // Padded barriers beside the gate, outside the track.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const x = side * (reach + 1.1);
      const z = 7 - i * 2.05;
      const pad = new THREE.BoxGeometry(0.4, 1.05, 1.95, 1, 1, 1);
      const slant = Math.atan((ground(x, z + 1) - ground(x, z - 1)) / 2);
      add(pad.rotateX(-slant).translate(x, ground(x, z) + 0.45, z), [finish ? CORAL : BLUE, CREAM, SUNNY][i % 3]);
    }
  }
  return merge(parts);
}
