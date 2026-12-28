import * as THREE from 'three';
import type { Track } from '../contracts';
import { clamp, makeRandom, smoothstep } from '../sim/math';
import { KICKER_BACK, KICKER_SHOULDER, RUN_OUT, RUN_UP } from '../sim/terrain';
import { FOG_FAR, SUN } from './atmosphere';
import { fbm } from './noise';

const ROW_STEP = 2.5;
const ROWS_PER_CHUNK = 40;
/** Further away than this, the snow is drawn with half the rows. */
const COARSE = 160;
/** Metres of snow covered by one tile of the detail texture. */
const TILE = 6;
/** This far beyond the edge nobody can ski any more, so the hills may differ from the physics. */
export const WILD = 49;

/** Columns across the slope: fine where people ski, coarse on the hillsides. */
const half = [2.5, 5, 7.5, 10, 12, 13.5, 15, 16.5, 18, 20, 22.5, 25.5, 29, 34, 40, 48, 57, 66, 74, 82, 92];
const COLUMNS = [...half.map((u) => -u).reverse(), 0, ...half];

/** Shadow map baked once per course: one row of texels every 0.65 m or so. */
const SHADE = { width: 512, length: 4096, half: 64 };

/** Height of the drawn snow. Beyond the reach of any racer, hills roll over the plain slope. */
export function hillHeight(track: Track, x: number, d: number, beyond: number): number {
  const wild = smoothstep(0, 22, beyond);
  return track.baseHeight(x, -d) + (wild > 0 ? wild * (fbm(d / 34 + 50, x / 40 + 50, 3) * 26 - 15) : 0);
}

/** The snow. The returned function hides the parts that are lost in the haze. */
export function addSnow(scene: THREE.Scene, track: Track): (camera: THREE.Camera) => void {
  const material = snowMaterial(bakeShade(track));
  const columns = COLUMNS.length;
  const pad = 2;
  const chunks = Math.ceil((RUN_UP + track.length + RUN_OUT) / (ROW_STEP * ROWS_PER_CHUNK));
  const rows = chunks * ROWS_PER_CHUNK + 1;

  // Heights of the whole course first, with spare rows at both ends for the slopes there.
  const heights = new Float32Array((rows + pad * 2) * columns);
  const centers = new Float32Array(rows + pad * 2);
  for (let r = 0; r < rows + pad * 2; r++) {
    const d = -RUN_UP + (r - pad) * ROW_STEP;
    centers[r] = track.centerX(d);
    const wildFrom = track.halfWidth(d) + WILD;
    COLUMNS.forEach((u, c) => {
      heights[r * columns + c] = hillHeight(track, centers[r] + u, d, Math.abs(u) - wildFrom);
    });
  }

  /** Triangles between the rows; far away, every second row will do. */
  const triangles = (step: number) => {
    const index: number[] = [];
    for (let r = 0; r < ROWS_PER_CHUNK; r += step) {
      for (let c = 0; c < columns - 1; c++) {
        const a = r * columns + c;
        const b = a + step * columns;
        index.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    return new THREE.Uint16BufferAttribute(index, 1);
  };
  const fine = triangles(1);
  const coarse = triangles(2);

  const vertices = (ROWS_PER_CHUNK + 1) * columns;
  const normal = new THREE.Vector3();
  const chunksOfSnow: { mesh: THREE.Mesh; near: THREE.BufferGeometry; far: THREE.BufferGeometry }[] = [];
  for (let chunk = 0; chunk < chunks; chunk++) {
    const positions = new Float32Array(vertices * 3);
    const normals = new Float32Array(vertices * 3);
    const uvs = new Float32Array(vertices * 2);
    /** Distance outside the track edge, and how deep in a hollow. */
    const lie = new Float32Array(vertices * 2);
    let v = 0;
    for (let i = 0; i <= ROWS_PER_CHUNK; i++) {
      const r = chunk * ROWS_PER_CHUNK + i + pad;
      const d = -RUN_UP + (r - pad) * ROW_STEP;
      const width = track.halfWidth(d);
      const shift = (centers[r + 1] - centers[r - 1]) / (2 * ROW_STEP);
      for (let c = 0; c < columns; c++, v++) {
        const at = r * columns + c;
        const u = COLUMNS[c];
        const left = Math.max(0, c - 1);
        const right = Math.min(columns - 1, c + 1);
        const across = (heights[at + right - c] - heights[at + left - c]) / (COLUMNS[right] - COLUMNS[left]);
        const down = (heights[at + columns] - heights[at - columns]) / (2 * ROW_STEP) - shift * across;
        // Slope across is dy/dx; slope down the course is -dy/dz.
        normal.set(-across, 1, down).normalize().toArray(normals, v * 3);
        positions.set([centers[r] + u, heights[at], -d], v * 3);
        uvs.set([u / TILE, (d + RUN_UP) / TILE], v * 2);
        const around = (heights[at - 2 * columns] + heights[at + 2 * columns]) / 2 - heights[at];
        lie.set([Math.abs(u) - width, clamp(around * 1.1, -1, 1)], v * 2);
      }
    }
    const near = new THREE.BufferGeometry();
    near.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    near.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    near.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    near.setAttribute('lie', new THREE.BufferAttribute(lie, 2));
    // The same vertices, joined up differently.
    const far = new THREE.BufferGeometry();
    for (const name in near.attributes) far.setAttribute(name, near.attributes[name]);
    near.setIndex(fine);
    far.setIndex(coarse);
    const mesh = new THREE.Mesh(near, material);
    mesh.userData.shapes = [near, far];
    chunksOfSnow.push({ mesh, near, far });
    scene.add(mesh);
  }

  const span = ROW_STEP * ROWS_PER_CHUNK;
  return (camera) => {
    const d = -camera.position.z;
    for (let i = 0; i < chunksOfSnow.length; i++) {
      const { mesh, near, far } = chunksOfSnow[i];
      const from = -RUN_UP + i * span;
      mesh.visible = from < d + FOG_FAR && from + span > d - 40;
      mesh.geometry = from > d + COARSE ? far : near;
    }
  };
}

/**
 * The detail tile. Red: groomed ridges running downhill. Green: soft lumps.
 * Blue: rare bright grains that glitter. It repeats without a seam.
 */
function detailTexture(): THREE.DataTexture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  const random = makeRandom(21);
  // Soft lumps, worked out coarsely and blown up: nobody sees the difference.
  const cells = 128;
  const lumps = new Float32Array(cells * cells);
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) lumps[y * cells + x] = fbm((x / cells) * 8, (y / cells) * 8, 4, 8);
  }
  const lump = (x: number, y: number) => {
    const fx = (x / size) * cells;
    const fy = (y / size) * cells;
    const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
    const [tx, ty] = [fx - x0, fy - y0];
    const at = (i: number, j: number) => lumps[((j + cells) % cells) * cells + ((i + cells) % cells)];
    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
  };
  const ridges = 32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const soft = lump(x, y);
      const other = lump((x * 2 + 170) % size, (y * 2 + 90) % size);
      const phase = (x / size) * ridges * Math.PI * 2 + (soft - 0.5) * 2.2;
      // Rounded crests with narrow grooves, worn away in patches.
      const crest = Math.pow(0.5 + 0.5 * Math.sin(phase), 0.6);
      const worn = smoothstep(0.7, 0.5, other);
      let ridge = 0.5 + (crest - 0.62) * 0.75 * worn + (other - 0.5) * 0.35;
      // The overlap between two passes of the groomer.
      const seam = Math.abs(((x + 256) % size) - 256 - (soft - 0.5) * 10);
      ridge += 0.28 * Math.exp(-((seam - 7) ** 2) / 14) - 0.42 * Math.exp(-(seam ** 2) / 16);
      const k = (y * size + x) * 4;
      data[k] = clamp(ridge, 0, 1) * 255;
      data[k + 1] = clamp(0.5 + (soft - 0.5) * 1.7, 0, 1) * 255;
      data[k + 2] = 0;
      data[k + 3] = 255;
    }
  }
  const stamp = (x: number, y: number, channel: number, value: number) => {
    const k = (((y + size) % size) * size + ((x + size) % size)) * 4 + channel;
    data[k] = clamp(data[k] + value * 255, 0, 255);
  };
  for (let i = 0; i < 900; i++) stamp(Math.floor(random() * size), Math.floor(random() * size), 2, 0.4 + random() * 0.6);
  // Crumbs of snow with a lit and a shaded side: they make speed visible.
  for (let i = 0; i < 90; i++) {
    const [cx, cy, r] = [Math.floor(random() * size), Math.floor(random() * size), 2 + random() * random() * 7];
    for (let y = -Math.ceil(r * 1.6); y <= r * 1.6; y++) {
      for (let x = -Math.ceil(r * 1.6); x <= r * 1.6; x++) {
        const inside = 1 - Math.hypot(x, y) / r;
        const cast = 1 - Math.hypot(x - r * 0.7, y + r * 0.45) / (r * 1.1);
        const value = inside > 0 ? 0.32 * Math.min(1, inside * 3) : cast > 0 ? -0.5 * Math.min(1, cast * 2) : 0;
        stamp(cx + x, cy + y, 0, value);
        stamp(cx + x, cy + y, 1, value * 0.6);
      }
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** Bakes soft shadows of everything that stands still into one map of the course. */
function bakeShade(track: Track): THREE.DataTexture {
  const { width, length, half: side } = SHADE;
  const data = new Uint8Array(width * length).fill(255);
  const metres = RUN_UP + track.length + RUN_OUT;
  const flat = Math.hypot(SUN.x, SUN.z);
  const awayX = -SUN.x / flat;
  const awayZ = -SUN.z / flat;
  const perX = width / (side * 2);
  const perD = length / metres;

  /** Darkens the ground around a point. `depth` gets the offset along and across the light. */
  const cast = (x: number, z: number, reachOut: number, depth: (along: number, across: number) => number) => {
    const d = -z;
    const u = x - track.centerX(d);
    const x0 = Math.max(0, Math.floor((u - reachOut + side) * perX));
    const x1 = Math.min(width - 1, Math.ceil((u + reachOut + side) * perX));
    const y0 = Math.max(0, Math.floor((d - reachOut + RUN_UP) * perD));
    const y1 = Math.min(length - 1, Math.ceil((d + reachOut + RUN_UP) * perD));
    for (let j = y0; j <= y1; j++) {
      const there = -RUN_UP + (j + 0.5) / perD;
      const bend = track.centerX(there);
      for (let i = x0; i <= x1; i++) {
        const dx = (i + 0.5) / perX - side + bend - x;
        const dz = -there - z;
        const dark = depth(dx * awayX + dz * awayZ, dz * awayX - dx * awayZ);
        if (dark > 0) data[j * width + i] *= 1 - dark;
      }
    }
  };

  for (const o of track.obstacles) {
    const tree = o.kind === 'tree';
    const long = (tree ? 5.2 : 1.7) * o.scale;
    const wide = (tree ? 1.2 : 0.95) * o.scale;
    cast(o.x, o.z, long + 1, (along, across) => {
      const t = along / long;
      const w = tree ? wide * (1 - clamp(t, 0, 1) * 0.85) : wide * Math.sqrt(Math.max(0, 1 - Math.max(0, t) ** 2));
      const body = t > -0.1 && t < 1 ? smoothstep(w + 0.3, w - 0.45, Math.abs(across)) * smoothstep(-0.1, 0.05, t) : 0;
      const foot = smoothstep(wide * 1.25, wide * 0.2, Math.hypot(along, across)) * 0.55;
      return Math.max(body * (1 - t * 0.35) * 0.85, foot);
    });
  }
  for (const k of track.kickers) {
    // Lower than the edge of the deck means in its shadow, as long as the light allows.
    const rise = SUN.y / flat;
    cast(k.x, k.z, k.length + 7, (along, across) => {
      const px = along * awayX - across * awayZ;
      const pz = along * awayZ + across * awayX;
      let dark = 0;
      for (let s = 0.6; s < 7; s += 0.7) {
        const qx = px - awayX * s;
        const qz = pz - awayZ * s;
        const on = qx * k.dirX + qz * k.dirZ;
        const off = Math.abs(-qx * k.dirZ + qz * k.dirX);
        if (on < -k.length || on > KICKER_BACK) continue;
        const top = k.height * (1 + Math.min(on, 0) / k.length) ** 2;
        const covered = smoothstep(k.halfWidth + KICKER_SHOULDER * 0.6, k.halfWidth, off);
        dark = Math.max(dark, covered * smoothstep(0, 0.5, top - s * rise));
      }
      return dark * 0.8;
    });
  }

  // The map's borders are repeated outwards, so they must be in the sun.
  for (let j = 0; j < length; j++) data[j * width] = data[(j + 1) * width - 1] = 255;

  const texture = new THREE.DataTexture(data, width, length, THREE.RedFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.unpackAlignment = 1;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  texture.userData.scale = [TILE / (side * 2), TILE / metres];
  return texture;
}

function snowMaterial(shade: THREE.DataTexture) {
  // As a property of the material, the shade map is freed together with it.
  const material = Object.assign(new THREE.MeshLambertMaterial({ map: detailTexture() }), { shadeMap: shade });
  const scale = shade.userData.scale as [number, number];
  material.onBeforeCompile = (shader) => {
    shader.uniforms.shadeMap = { value: shade };
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute vec2 lie;\nvarying vec2 vLie;\nvarying vec2 vShadeUv;\nvoid main() {\n  vLie = lie;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
  vShadeUv = vec2(uv.x * ${scale[0].toFixed(6)} + 0.5, uv.y * ${scale[1].toFixed(8)});`);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform sampler2D shadeMap;\nvarying vec2 vLie;\nvarying vec2 vShadeUv;\nvoid main() {')
      .replace('#include <map_fragment>', /* glsl */ `
  vec3 fine = texture2D(map, vMapUv).rgb;
  // The same tile much larger and turned: big soft patches that hide the repeat.
  vec3 broad = texture2D(map, vec2(vMapUv.x * 0.21 + vMapUv.y * 0.05, vMapUv.y * 0.117 - vMapUv.x * 0.06)).rgb;
  float patches = broad.g - 0.5;
  float powder = smoothstep(-0.35, 0.5, vLie.x + patches * 2.6);
  float relief = mix((fine.r - 0.5) * 0.72, (fine.g - 0.5) * 0.36, powder);
  // Loose snow is pushed up along both edges of the piste.
  float bank = vLie.x + patches * 1.4;
  relief += 0.2 * exp(-(bank - 1.2) * (bank - 1.2) * 3.0);
  float hollow = clamp(vLie.y, 0.0, 1.0);
  vec3 snow = mix(vec3(0.97, 0.975, 0.985), vec3(0.82, 0.9, 0.995), powder);
  // A blue shadow line along the edge, wide enough to read from far ahead.
  snow = mix(snow, vec3(0.5, 0.7, 0.97), 0.62 * exp(-(bank - 0.1) * (bank - 0.1) * 2.2));
  snow = mix(snow, vec3(0.62, 0.78, 0.98), clamp(hollow * 0.55 + max(-patches, 0.0) * 0.4, 0.0, 0.6));
  snow = mix(snow, vec3(0.55, 0.73, 0.97), clamp(-relief * 1.5, 0.0, 0.75));
  diffuseColor.rgb = snow * (1.0 + max(relief, 0.0) * 0.45 + max(-vLie.y, 0.0) * 0.1);`)
      .replace('#include <lights_fragment_end>', /* glsl */ `#include <lights_fragment_end>
  reflectedLight.directDiffuse *= texture2D(shadeMap, vShadeUv).r;
  // Glitter: each grain flashes only from some angles.
  float flash = fract(fine.b * 7.0 + dot(normalize(vViewPosition), vec3(11.0, 17.0, 5.0)));
  reflectedLight.directDiffuse += smoothstep(0.3, 0.7, fine.b) * smoothstep(0.75, 1.0, flash) * reflectedLight.directDiffuse * 2.0;`);
  };
  return material;
}
