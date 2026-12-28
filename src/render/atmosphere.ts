import * as THREE from 'three';
import { clamp, makeRandom, smoothstep } from '../sim/math';
import { fbm, noise } from './noise';
import { canvasTexture } from './shapes';

/**
 * Light, air and sky. The art direction is in docs/ART.md.
 *
 * The haze and the sky share one colour function, written straight in screen
 * colours, so far things dissolve into exactly the sky behind them.
 */
export const PALETTE = {
  sun: 0xffeac4,
  skyLight: 0xa9cbff,
  bounce: 0xc0d8f2,
  fill: 0xd9e6ff,
  hazeCool: 0xcfe5fa,
  hazeWarm: 0xffe8cd,
  skyLow: 0x8dc6f6,
  skyHigh: 0x2f7fd6,
} as const;

/** Where the light comes from: a morning sun from the left, a little ahead. */
export const SUN = new THREE.Vector3(-0.72, 0.52, -0.42).normalize();
/** Where the glow is drawn: lower and further ahead, so that it is in view. A deliberate cheat. */
const GLOW = new THREE.Vector3(-0.42, 0.17, -0.9).normalize();

const FOG_NEAR = 60;
/** Everything beyond this distance has dissolved completely and need not be drawn. */
export const FOG_FAR = 540;

/** A colour as it appears on screen, for shader code. */
const glsl = (hex: number) =>
  `vec3(${[16, 8, 0].map((s) => (((hex >> s) & 255) / 255).toFixed(4)).join(',')})`;
const glslVector = (v: THREE.Vector3) => `vec3(${v.toArray().map((n) => n.toFixed(4)).join(',')})`;

const HAZE_GLSL = /* glsl */ `
vec3 hazeColor(vec3 dir) {
  float toSun = max(dot(dir, ${glslVector(GLOW)}), 0.0);
  return mix(${glsl(PALETTE.hazeCool)}, ${glsl(PALETTE.hazeWarm)}, toSun * toSun * toSun * 0.9);
}`;

// Every fogged material gets this haze, whoever makes it. Imported before anything compiles.
Object.assign(THREE.ShaderChunk, {
  fog_pars_vertex: /* glsl */ `
#ifdef USE_FOG
  varying vec3 vFogDir;
#endif`,
  // The view rotation undone: a direction in world space.
  fog_vertex: /* glsl */ `
#ifdef USE_FOG
  vFogDir = mvPosition.xyz * mat3(viewMatrix);
#endif`,
  fog_pars_fragment: /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform float fogNear;
  uniform float fogFar;
  varying vec3 vFogDir;
  ${HAZE_GLSL}
#endif`,
  fog_fragment: /* glsl */ `
#ifdef USE_FOG
  float fogDepth = length(vFogDir);
  float fogFactor = clamp((fogDepth - fogNear) / (fogFar - fogNear), 0.0, 1.0);
  fogFactor *= 0.5 + 0.5 * fogFactor;
  gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(vFogDir / fogDepth), fogFactor);
#endif`,
});

export function addLight(scene: THREE.Scene) {
  scene.fog = new THREE.Fog(PALETTE.hazeCool, FOG_NEAR, FOG_FAR);
  const sky = new THREE.HemisphereLight(PALETTE.skyLight, PALETTE.bounce, 1.9);
  const sun = new THREE.DirectionalLight(PALETTE.sun, 3.9);
  sun.position.copy(SUN);
  // Players see everything from its shaded side. This light from behind the
  // camera brightens what stands up, and hardly touches the slope itself.
  const fill = new THREE.DirectionalLight(PALETTE.fill, 1.5);
  fill.position.set(0.25, 0.3, 1);
  // Where a light is only gives its direction, so lights stay behind when RaceView moves the scene.
  for (const light of [sky, sun, fill]) {
    scene.add(light);
    light.updateMatrixWorld();
    light.matrixWorldAutoUpdate = false;
  }
}

/** The same haze as the shader's, for baked colours. Colours here are screen colours. */
function haze(dir: THREE.Vector3, out: THREE.Color): THREE.Color {
  const toSun = Math.max(dir.dot(GLOW), 0);
  return out.copy(HAZE_COOL).lerp(HAZE_WARM, toSun ** 3 * 0.9);
}
const screenColor = (hex: number) => new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);
const HAZE_COOL = screenColor(PALETTE.hazeCool);
const HAZE_WARM = screenColor(PALETTE.hazeWarm);

/** Sky, mountains and clouds. They follow the camera, so they are endlessly far away. */
export function addSky(scene: THREE.Scene): (camera: THREE.Camera) => void {
  const sky = new THREE.Group();
  const clouds = cloudMesh();
  sky.add(mountainMesh(), domeMesh(), clouds);
  scene.add(sky);
  return (camera) => sky.position.copy(camera.position);
}

function domeMesh() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: /* glsl */ `
varying vec3 vDir;
${HAZE_GLSL}
void main() {
  vec3 dir = normalize(vDir);
  float up = max(dir.y, 0.0);
  float toSun = max(dot(dir, ${glslVector(GLOW)}), 0.0);
  vec3 color = mix(hazeColor(dir), ${glsl(PALETTE.skyLow)}, smoothstep(0.0, 0.26, up));
  color = mix(color, ${glsl(PALETTE.skyHigh)}, smoothstep(0.12, 0.72, up));
  float glow = pow(toSun, 9.0) * 0.28 + pow(toSun, 90.0) * 0.45 + smoothstep(0.9984, 0.999, toSun);
  color = mix(color, vec3(1.0, 0.965, 0.87), min(glow, 1.0));
  // A little grain hides the colour steps of long gradients.
  color += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(color, 1.0);
}`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(950, 24, 16), material);
  dome.frustumCulled = false;
  // After everything solid, so that hidden sky costs nothing.
  dome.renderOrder = 2;
  return dome;
}

const RANGE = { arc: 2.3, columns: 170, rows: 24, near: 330, far: 940 };

/** Peaks as angle from straight ahead, distance, height above the eye and width. */
const PEAKS: [number, number, number, number][] = (() => {
  const random = makeRandom(31);
  const list: [number, number, number, number][] = [];
  // Big ones far away, with a rhythm of tall and low; smaller ones in front.
  for (let i = 0; i < 17; i++) {
    const angle = ((i + 0.5 + (random() - 0.5) * 0.6) / 17 - 0.5) * 4.6;
    const tall = i % 3 === 1 ? 175 + random() * 45 : 75 + random() * 60;
    list.push([angle, 720 + random() * 90, tall, 210 + tall * 0.7 + random() * 50]);
  }
  for (let i = 0; i < 20; i++) {
    const angle = ((i + 0.5 + (random() - 0.5) * 0.8) / 20 - 0.5) * 4.6;
    list.push([angle, 500 + random() * 70, random() * 45 - 25, 130 + random() * 70]);
  }
  return list;
})();
const GROUND = -165;

/** Height of the far ranges, relative to the camera. */
function rangeHeight(x: number, z: number): number {
  let y = GROUND;
  // Bent coordinates turn round cones into ridges and gullies.
  const bx = x + (fbm(x / 95 + 3, z / 95, 3) - 0.5) * 130;
  const bz = z + (fbm(x / 95, z / 95 + 8, 3) - 0.5) * 130;
  for (const [angle, r, tall, wide] of PEAKS) {
    const away = Math.hypot(bx - Math.sin(angle) * r, bz + Math.cos(angle) * r) / wide;
    if (away < 1) y = Math.max(y, GROUND + (tall - GROUND) * (1 - away) ** 1.25);
  }
  return y + (fbm(x / 42, z / 42, 3) - 0.5) * 24;
}

function mountainMesh() {
  const { arc, columns, rows, near, far } = RANGE;
  const grid: THREE.Vector3[] = [];
  const random = makeRandom(5);
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const angle = ((c + (random() - 0.5) * 0.5) / columns - 0.5) * 2 * arc;
      const radius = near + ((far - near) * (r + (random() - 0.5) * 0.5)) / rows;
      const x = Math.sin(angle) * radius;
      const z = -Math.cos(angle) * radius;
      grid.push(new THREE.Vector3(x, rangeHeight(x, z), z));
    }
  }

  const count = columns * rows * 6;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const lit = screenColor(0xfffaf0);
  const shade = screenColor(0x8fb4e6);
  const rockLit = screenColor(0x9aa3c4);
  const rockShade = screenColor(0x5f7fba);
  const [color, dark, air] = [new THREE.Color(), new THREE.Color(), new THREE.Color()];
  const [ab, ac, middle] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  let v = 0;
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
    const n = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize();
    middle.copy(a).add(b).add(c).divideScalar(3);
    const sunny = smoothstep(-0.05, 0.6, n.dot(SUN));
    // Rock shows through on steep faces, in patches.
    const bare = smoothstep(0.62, 0.38, n.y + (noise(middle.x / 30, middle.z / 30) - 0.5) * 0.5) * 0.62;
    color.copy(shade).lerp(lit, sunny).lerp(dark.copy(rockShade).lerp(rockLit, sunny), bare);
    const distance = middle.length();
    for (const p of [a, b, c]) {
      p.toArray(positions, v * 3);
      // Thicker air further away and lower down.
      const thick = clamp(
        0.24 + 0.24 * smoothstep(420, 850, distance) + 0.75 * smoothstep(30, -80, p.y), 0, 1);
      dark.copy(color).lerp(haze(middle.copy(p).normalize(), air), thick).toArray(colors, v * 3);
      v++;
    }
  };
  const row = columns + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * row + c;
      face(grid[i], grid[i + 1], grid[i + row]);
      face(grid[i + 1], grid[i + row + 1], grid[i + row]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(g, screenMaterial({ vertexColors: true }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}

/** An unlit material whose colours reach the screen untouched. */
function screenMaterial(parameters: THREE.MeshBasicMaterialParameters) {
  const material = new THREE.MeshBasicMaterial({ ...parameters, fog: false, toneMapped: false });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', '');
  };
  return material;
}

/** Soft fair-weather clouds: a few large cards around the horizon, all in one mesh. */
function cloudMesh() {
  const random = makeRandom(12);
  const texture = canvasTexture(512, 256, (ctx) => {
    for (const top of [0, 128]) {
      for (let i = 0; i < 130; i++) {
        // Puffs pile up in the middle and thin out to the sides; the bottom stays flat.
        const across = (random() + random() + random()) / 1.5 - 1;
        const tall = (1 - across * across) * (0.55 + 0.45 * noise(across * 3 + top, 2));
        const size = 8 + 22 * tall * random();
        const x = 256 + across * 215;
        const y = top + 104 - size - random() * tall * 62;
        const warm = (y - top) / 110;
        const puff = ctx.createRadialGradient(x - size * 0.3, y - size * 0.3, 0, x, y, size);
        const tone = `${Math.round(255 - warm * 32)},${Math.round(252 - warm * 14)},${Math.round(246 + warm * 6)}`;
        puff.addColorStop(0, `rgba(${tone},0.5)`);
        puff.addColorStop(0.6, `rgba(${tone},0.24)`);
        puff.addColorStop(1, `rgba(${tone},0)`);
        ctx.fillStyle = puff;
        ctx.fillRect(x - size, y - size, size * 2, size * 2);
      }
    }
  });
  texture.colorSpace = THREE.NoColorSpace;

  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const cards = 11;
  for (let i = 0; i < cards; i++) {
    const angle = ((i + 0.5 + (random() - 0.5) * 0.7) / cards - 0.5) * 4.4;
    const wide = 0.2 + random() * 0.2;
    const low = 0.13 + random() * 0.2;
    const tall = wide * 0.42;
    const v = i % 2 ? 0 : 0.5;
    for (const [s, t] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) {
      const a = angle + s * wide;
      positions.push(Math.sin(a) * 920, (low + t * tall) * 920, -Math.cos(a) * 920);
      uvs.push((s + 1) / 2, v + t * 0.5);
    }
    const b = i * 4;
    index.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  const mesh = new THREE.Mesh(g, screenMaterial({ map: texture, transparent: true, opacity: 0.9, depthWrite: false }));
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
