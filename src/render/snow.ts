import * as THREE from 'three';
import type { Track } from '../contracts';
import { iceDepth } from '../sim/ice';
import { clamp, makeRandom, smoothstep } from '../sim/math';
import { obstaclesBetween } from '../sim/obstacles';
import { ravineAt } from '../sim/ravine';
import { KICKER_BACK, KICKER_SHOULDER, RUN_OUT, RUN_UP } from '../sim/terrain';
import { SUN } from './atmosphere';
import { fbm } from './noise';
import { type Scenery, Strip, type Work } from './streaming';

const ROW_STEP = 2.5;
const ROWS_PER_CHUNK = 40;
const SPAN = ROW_STEP * ROWS_PER_CHUNK;
/** Further away than this, the snow is drawn with half the rows. */
const COARSE = 160;
/** Metres of snow covered by one tile of the detail texture. */
const TILE = 6;
/** Tiles after which the shader's patterns repeat: texture coordinates start again there and stay precise. */
const PATTERN = 1000;
/** This far beyond the edge nobody can ski any more, so the hills may differ from the physics. */
export const WILD = 49;

/** Columns across the slope: fine where people ski, coarse on the hillsides. */
const half = [2.5, 5, 7.5, 10, 12, 13.5, 15, 16.5, 18, 20, 22.5, 25.5, 29, 34, 40, 48, 57, 66, 74, 82, 92];
/** The column at the edge of a ridge. */
const RIDGE_EDGE = 5;
/** From here outwards, columns are where they always are. */
const UNMOVED = 40;
const COLUMNS = [...half.map((u) => -u).reverse(), 0, ...half];

/** Shadow map of one chunk, with a margin at both ends: one row of texels every 0.64 m. */
const SHADE = { width: 512, length: 176, half: 64, margin: 6 };

/** Height of the drawn snow. Beyond the reach of any racer, hills roll over the plain slope. */
export function hillHeight(track: Track, x: number, d: number, beyond: number): number {
  const wild = smoothstep(0, 22, beyond);
  return track.baseHeight(x, -d) + (wild > 0 ? wild * (fbm(d / 34 + 50, x / 40 + 50, 3) * 26 - 15) : 0);
}

/** Offset of a column. On a ridge, the columns move so that one lies along the edge of the path. */
function columnAt(c: number, ridge: number): number {
  const u = COLUMNS[c];
  const out = Math.abs(u);
  if (ridge === 0 || out >= UNMOVED) return u;
  return Math.sign(u) * (out <= RIDGE_EDGE ? (out * ridge) / RIDGE_EDGE : ridge + ((out - RIDGE_EDGE) * (UNMOVED - ridge)) / (UNMOVED - RIDGE_EDGE));
}

/** Spare rows at both ends of a chunk, for the slopes there. */
const PAD = 2;

interface Chunk {
  mesh: THREE.Mesh;
  near: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
  shade: THREE.DataTexture;
  /** Heights above the chunk's own origin, and the middle of the course, row by row. */
  heights: Float32Array;
  centers: Float64Array;
}

export function addSnow(scene: THREE.Scene, track: Track): Scenery {
  const detail = detailTexture();
  const columns = COLUMNS.length;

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

  function make(): Chunk {
    const near = new THREE.BufferGeometry();
    near.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
    near.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3));
    near.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vertices * 2), 2));
    // Distance outside the track edge, how deep in a hollow, how much bare rock, and how dark a pit.
    near.setAttribute('lie', new THREE.BufferAttribute(new Float32Array(vertices * 4), 4));
    // How far inside a patch of ice.
    near.setAttribute('ice', new THREE.BufferAttribute(new Float32Array(vertices), 1));
    near.boundingSphere = new THREE.Sphere();
    // The same vertices, joined up differently.
    const far = new THREE.BufferGeometry();
    for (const name in near.attributes) far.setAttribute(name, near.attributes[name]);
    far.boundingSphere = near.boundingSphere;
    near.setIndex(fine);
    far.setIndex(coarse);
    const shade = shadeTexture();
    const mesh = new THREE.Mesh(near, snowMaterial(detail, shade));
    mesh.userData.shapes = [near, far];
    scene.add(mesh);
    const rows = ROWS_PER_CHUNK + 1 + PAD * 2;
    return { mesh, near, far, shade, heights: new Float32Array(rows * columns), centers: new Float64Array(rows) };
  }

  function* fill({ mesh, near, shade, heights, centers }: Chunk, from: number): Work {
    const originX = track.centerX(from);
    const originY = track.baseHeight(originX, -from);
    mesh.position.set(originX, originY, -from);
    for (let r = 0; r < centers.length; r++) {
      const d = from + (r - PAD) * ROW_STEP;
      centers[r] = track.centerX(d);
      const wildFrom = track.halfWidth(d) + WILD;
      const ridge = ravineAt(track, d) ? track.halfWidth(d) : 0;
      for (let c = 0; c < columns; c++) {
        const u = columnAt(c, ridge);
        heights[r * columns + c] = hillHeight(track, centers[r] + u, d, Math.abs(u) - wildFrom) - originY;
      }
      if (r % 9 === 8) yield;
    }

    const positions = near.attributes.position.array as Float32Array;
    const normals = near.attributes.normal.array as Float32Array;
    const uvs = near.attributes.uv.array as Float32Array;
    const lie = near.attributes.lie.array as Float32Array;
    const ice = near.attributes.ice.array as Float32Array;
    const tiles = (from + RUN_UP) / TILE;
    const tilesBefore = Math.floor(tiles / PATTERN) * PATTERN;
    let v = 0;
    for (let i = 0; i <= ROWS_PER_CHUNK; i++) {
      const r = i + PAD;
      const d = from + i * ROW_STEP;
      const width = track.halfWidth(d);
      const ridge = ravineAt(track, d) ? width : 0;
      const path = heights[r * columns + (columns >> 1)];
      const shift = (centers[r + 1] - centers[r - 1]) / (2 * ROW_STEP);
      for (let c = 0; c < columns; c++, v++) {
        const at = r * columns + c;
        const u = columnAt(c, ridge);
        const left = Math.max(0, c - 1);
        const right = Math.min(columns - 1, c + 1);
        const across = (heights[at + right - c] - heights[at + left - c]) / (columnAt(right, ridge) - columnAt(left, ridge));
        const down = (heights[at + columns] - heights[at - columns]) / (2 * ROW_STEP) - shift * across;
        // Slope across is dy/dx; slope down the course is -dy/dz.
        normal.set(-across, 1, down).normalize().toArray(normals, v * 3);
        positions[v * 3] = centers[r] + u - originX;
        positions[v * 3 + 1] = heights[at];
        positions[v * 3 + 2] = -i * ROW_STEP;
        uvs[v * 2] = u / TILE;
        uvs[v * 2 + 1] = (d + RUN_UP) / TILE - tilesBefore;
        const around = (heights[at - 2 * columns] + heights[at + 2 * columns]) / 2 - heights[at];
        ice[v] = iceDepth(track, d, u);
        lie[v * 4] = Math.abs(u) - width;
        lie[v * 4 + 1] = clamp(around * 1.1, -1, 1);
        lie[v * 4 + 3] = ridge > 0 ? smoothstep(4, 38, path - heights[at]) : 0;
        lie[v * 4 + 2] = ridge > 0 && Math.abs(u) > width + 1 ? smoothstep(0.7, 1.8, Math.hypot(across, down)) : 0;
      }
      if (i % 20 === 19) yield;
    }
    for (const name in near.attributes) near.attributes[name].needsUpdate = true;
    near.computeBoundingSphere();
    yield;
    yield* bakeShade(track, from, shade);
  }

  return new Strip<Chunk>({
    span: SPAN,
    start: -RUN_UP,
    pieces: Math.ceil((RUN_UP + track.length + RUN_OUT) / SPAN),
    make,
    fill,
    show: ({ mesh, near, far }, visible, ahead) => {
      mesh.visible = visible;
      mesh.geometry = ahead > COARSE ? far : near;
    },
  });
}
const normal = new THREE.Vector3();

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

function shadeTexture(): THREE.DataTexture {
  const { width, length } = SHADE;
  const texture = new THREE.DataTexture(new Uint8Array(width * length), width, length, THREE.RedFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.unpackAlignment = 1;
  texture.anisotropy = 4;
  return texture;
}

/** Bakes soft shadows of everything that stands still into the map of one chunk. */
function* bakeShade(track: Track, from: number, texture: THREE.DataTexture): Work {
  const { width, length, half: side, margin } = SHADE;
  const data = texture.image.data as Uint8Array;
  data.fill(255);
  const start = from - margin;
  const flat = Math.hypot(SUN.x, SUN.z);
  const awayX = -SUN.x / flat;
  const awayZ = -SUN.z / flat;
  const perX = width / (side * 2);
  const perD = length / (SPAN + margin * 2);

  /** Darkens the ground around a point. `depth` gets the offset along and across the light. */
  function* cast(x: number, z: number, reachOut: number, depth: (along: number, across: number) => number): Work {
    const d = -z;
    const u = x - track.centerX(d);
    const x0 = Math.max(0, Math.floor((u - reachOut + side) * perX));
    const x1 = Math.min(width - 1, Math.ceil((u + reachOut + side) * perX));
    const y0 = Math.max(0, Math.floor((d - reachOut - start) * perD));
    const y1 = Math.min(length - 1, Math.ceil((d + reachOut - start) * perD));
    for (let j = y0; j <= y1; j++) {
      const there = start + (j + 0.5) / perD;
      const bend = track.centerX(there);
      for (let i = x0; i <= x1; i++) {
        const dx = (i + 0.5) / perX - side + bend - x;
        const dz = -there - z;
        const dark = depth(dx * awayX + dz * awayZ, dz * awayX - dx * awayZ);
        if (dark > 0) data[j * width + i] *= 1 - dark;
      }
      work += x1 - x0;
      if (work > 5000) {
        work = 0;
        yield;
      }
    }
  }
  /** Texels since the last pause. */
  let work = 0;

  for (const o of obstaclesBetween(track, start - 12, from + SPAN + margin + 12)) {
    const tree = o.kind === 'tree';
    const long = (tree ? 5.2 : 1.7) * o.scale;
    const wide = (tree ? 1.2 : 0.95) * o.scale;
    yield* cast(o.x, o.z, long + 1, (along, across) => {
      const t = along / long;
      const w = tree ? wide * (1 - clamp(t, 0, 1) * 0.85) : wide * Math.sqrt(Math.max(0, 1 - Math.max(0, t) ** 2));
      const body = t > -0.1 && t < 1 ? smoothstep(w + 0.3, w - 0.45, Math.abs(across)) * smoothstep(-0.1, 0.05, t) : 0;
      const foot = smoothstep(wide * 1.25, wide * 0.2, Math.hypot(along, across)) * 0.55;
      return Math.max(body * (1 - t * 0.35) * 0.85, foot);
    });
  }
  for (const k of track.kickers) {
    if (k.d < start - k.length - 7 || k.d > from + SPAN + margin + k.length + 7) continue;
    // Lower than the edge of the deck means in its shadow, as long as the light allows.
    const rise = SUN.y / flat;
    yield* cast(k.x, k.z, k.length + 7, (along, across) => {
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

  texture.needsUpdate = true;
}

function snowMaterial(detail: THREE.DataTexture, shade: THREE.DataTexture) {
  // As a property of the material, the shade map is freed together with it.
  const material = Object.assign(new THREE.MeshLambertMaterial({ map: detail }), { shadeMap: shade });
  const { half, margin } = SHADE;
  const whole = SPAN + margin * 2;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.shadeMap = { value: shade };
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute vec4 lie;\nattribute float ice;\nvarying vec4 vLie;\nvarying float vIce;\nvarying vec2 vShadeUv;\nvoid main() {\n  vLie = lie;\n  vIce = ice;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
  vShadeUv = vec2(uv.x * ${(TILE / (half * 2)).toFixed(6)} + 0.5, (${margin.toFixed(1)} - position.z) / ${whole.toFixed(1)});`);
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform sampler2D shadeMap;\nvarying float vIce;\nvarying vec4 vLie;\nvarying vec2 vShadeUv;\nvoid main() {')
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
  // The sides of a ravine are too steep for snow.
  snow = mix(snow, vec3(0.27, 0.33, 0.47) + patches * 0.3, vLie.z);
  diffuseColor.rgb = snow * (1.0 + max(relief, 0.0) * 0.45 + max(-vLie.y, 0.0) * 0.1);
  // Ice: smooth and turquoise, darker towards the middle, with a bright rim and white scratches downhill.
  float iceEdge = vIce + patches * 0.7;
  float icy = smoothstep(-0.1, 0.12, iceEdge);
  if (icy > 0.0) {
    float scratch = texture2D(map, vec2(vMapUv.x * 0.83 + 0.3, vMapUv.y * 0.045)).b;
    vec3 ice = mix(vec3(0.3, 0.74, 0.88), vec3(0.09, 0.44, 0.68), smoothstep(0.2, 2.2, iceEdge + patches * 2.0));
    ice = mix(ice, vec3(0.93, 0.99, 1.0), max(smoothstep(0.6, 0.15, iceEdge) * 0.95, smoothstep(0.05, 0.3, scratch) * 0.6));
    diffuseColor.rgb = mix(diffuseColor.rgb, ice, icy);
  }
  // Nobody can see how deep it goes.
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.004, 0.008, 0.03), vLie.w);`)
      .replace('#include <lights_fragment_end>', /* glsl */ `#include <lights_fragment_end>
  reflectedLight.directDiffuse *= texture2D(shadeMap, vShadeUv).r;
  // Ice mirrors the sky, most where it is seen at a low angle.
  float mirror = icy * pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 4.0);
  reflectedLight.indirectDiffuse += mirror * vec3(0.55, 0.75, 0.9) * ambientLightColor * 0.2;
  // Glitter: each grain flashes only from some angles.
  float flash = fract(fine.b * 7.0 + dot(normalize(vViewPosition), vec3(11.0, 17.0, 5.0)));
  reflectedLight.directDiffuse += smoothstep(0.3, 0.7, fine.b) * smoothstep(0.75, 1.0, flash) * reflectedLight.directDiffuse * 2.0;`)
      // Haze would show the bottom of a pit from far away.
      .replace('#include <fog_fragment>', '#include <fog_fragment>\n  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.05, 0.07, 0.17), vLie.w * vLie.w * 0.85);');
  };
  return material;
}
