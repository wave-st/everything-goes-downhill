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
export interface Look {
  sun: number;
  sunPower: number;
  skyLight: number;
  bounce: number;
  skyPower: number;
  fill: number;
  fillPower: number;
  /** Away from the sun; towards it the haze is warmer. */
  haze: number;
  skyLow: number;
  skyHigh: number;
  glow: number;
  /** Far mountains, in light and in shade. */
  lit: number;
  shade: number;
  rockLit: number;
  rockShade: number;
  clouds: number;
  cloudOpacity: number;
  /** Tint of snow drawn without lights, such as spray and tracks. */
  loose: number;
}

const DAY: Look = {
  sun: 0xffeac4,
  sunPower: 3.9,
  skyLight: 0xa9cbff,
  bounce: 0xc0d8f2,
  skyPower: 1.9,
  fill: 0xd9e6ff,
  fillPower: 1.5,
  haze: 0xcfe5fa,
  skyLow: 0x8dc6f6,
  skyHigh: 0x2f7fd6,
  glow: 0xfff6de,
  lit: 0xfffaf0,
  shade: 0x8fb4e6,
  rockLit: 0x9aa3c4,
  rockShade: 0x5f7fba,
  clouds: 0xffffff,
  cloudOpacity: 0.9,
  loose: 0xffffff,
};

/** A full moon where the sun was. Bright enough to see everything that matters as early as by day. */
const NIGHT: Look = {
  sun: 0xc3d4ff,
  sunPower: 1.5,
  skyLight: 0x6f93ea,
  bounce: 0x5f7fce,
  skyPower: 0.95,
  fill: 0x9db4f5,
  fillPower: 0.7,
  haze: 0x2a4078,
  skyLow: 0x1a2a62,
  skyHigh: 0x070b26,
  glow: 0xe9f0ff,
  lit: 0x7f97d0,
  shade: 0x2c4180,
  rockLit: 0x4a5a92,
  rockShade: 0x1f2f66,
  clouds: 0x5068a8,
  cloudOpacity: 0.35,
  loose: 0x8ea2dc,
};
export const lookOf = (isNight: boolean) => (isNight ? NIGHT : DAY);

/** On a wild mountain one race in three is at night. Follows from the seed, so that everybody sees the same. */
export const isNightSeed = (seed: number) => makeRandom(Math.imul(seed, 0x2c1b3c6d) ^ 0x4e)() < 1 / 3;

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

/** Towards the sun the haze is warmer, by these factors. */
const WARMER = new THREE.Vector3(1.2319, 1.0131, 0.82);
/** `cool` is the colour of the scene's fog, which three.js passes on as it appears on screen. */
const HAZE_GLSL = /* glsl */ `
vec3 hazeColor(vec3 dir, vec3 cool) {
  float toSun = max(dot(dir, ${glslVector(GLOW)}), 0.0);
  return mix(cool, cool * ${glslVector(WARMER)}, toSun * toSun * toSun * 0.9);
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
  gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(vFogDir / fogDepth, fogColor), fogFactor);
#endif`,
});

export function addLight(scene: THREE.Scene, look: Look) {
  scene.fog = new THREE.Fog(look.haze, FOG_NEAR, FOG_FAR);
  const sky = new THREE.HemisphereLight(look.skyLight, look.bounce, look.skyPower);
  const sun = new THREE.DirectionalLight(look.sun, look.sunPower);
  sun.position.copy(SUN);
  // Players see everything from its shaded side. This light from behind the
  // camera brightens what stands up, and hardly touches the slope itself.
  const fill = new THREE.DirectionalLight(look.fill, look.fillPower);
  fill.position.set(0.25, 0.3, 1);
  // Where a light is only gives its direction, so lights stay behind when RaceView moves the scene.
  for (const light of [sky, sun, fill]) {
    scene.add(light);
    light.updateMatrixWorld();
    light.matrixWorldAutoUpdate = false;
  }
}

/** The same haze as the shader's, for baked colours. Colours here are screen colours. */
function haze(cool: THREE.Color, dir: THREE.Vector3, out: THREE.Color): THREE.Color {
  const warm = Math.max(dir.dot(GLOW), 0) ** 3 * 0.9;
  return out.setRGB(
    cool.r * (1 + (WARMER.x - 1) * warm), cool.g * (1 + (WARMER.y - 1) * warm), cool.b * (1 + (WARMER.z - 1) * warm),
    THREE.LinearSRGBColorSpace,
  );
}
const screenColor = (hex: number) => new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);

/** Sky, mountains and clouds. They follow the camera, so they are endlessly far away. */
export function addSky(scene: THREE.Scene, look: Look): (camera: THREE.Camera) => void {
  const sky = new THREE.Group();
  const time = { value: 0 };
  sky.add(mountainMesh(look), domeMesh(look, time), cloudMesh(look));
  scene.add(sky);
  return (camera) => {
    sky.position.copy(camera.position);
    time.value = (performance.now() / 1000) % 3600;
  };
}

/** Stars, and northern lights: slow green curtains with violet tops. */
const NIGHT_SKY = /* glsl */ `
  vec3 grid = dir * 85.0;
  vec3 cell = floor(grid);
  vec3 chance = fract(sin(vec3(dot(cell, vec3(127.1, 311.7, 74.7)), dot(cell, vec3(269.5, 183.3, 246.1)), dot(cell, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
  float star = chance.x > 0.965 ? smoothstep(0.2, 0.04, length(fract(grid) - 0.3 - 0.4 * chance)) : 0.0;
  color += star * (0.35 + 0.65 * chance.y) * smoothstep(0.08, 0.3, up);
  float angle = atan(dir.x, -dir.z);
  for (int i = 0; i < 2; i++) {
    float k = float(i);
    float wave = 0.09 * sin(angle * 3.1 + time * 0.09 + k * 2.4) + 0.05 * sin(angle * 7.3 - time * 0.13 + k);
    float above = up - (0.15 + k * 0.17 + wave);
    float curtain = smoothstep(-0.015, 0.02, above) * exp(-max(above, 0.0) * 9.0);
    float rays = 0.6 + 0.4 * sin(angle * 41.0 + time * 0.35 + 3.0 * sin(angle * 9.0 + time * 0.1));
    float strength = curtain * rays * (0.55 + 0.45 * sin(angle * 2.0 + time * 0.07 + k * 3.0));
    color += strength * mix(vec3(0.1, 0.62, 0.4), vec3(0.4, 0.2, 0.62), smoothstep(0.02, 0.22, above));
  }`;

function domeMesh(look: Look, time: { value: number }) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { time },
    vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: /* glsl */ `
varying vec3 vDir;
uniform float time;
${HAZE_GLSL}
void main() {
  vec3 dir = normalize(vDir);
  float up = max(dir.y, 0.0);
  float toSun = max(dot(dir, ${glslVector(GLOW)}), 0.0);
  vec3 color = mix(hazeColor(dir, ${glsl(look.haze)}), ${glsl(look.skyLow)}, smoothstep(0.0, 0.26, up));
  color = mix(color, ${glsl(look.skyHigh)}, smoothstep(0.12, 0.72, up));
  ${look === NIGHT ? NIGHT_SKY : ''}
  float glow = (pow(toSun, 9.0) * 0.28 + pow(toSun, 90.0) * 0.45) * ${look === NIGHT ? '0.45' : '1.0'} + smoothstep(0.9984, 0.999, toSun);
  color = mix(color, ${glsl(look.glow)}, min(glow, 1.0));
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

function mountainMesh(look: Look) {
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
  const lit = screenColor(look.lit);
  const shade = screenColor(look.shade);
  const rockLit = screenColor(look.rockLit);
  const rockShade = screenColor(look.rockShade);
  const cool = screenColor(look.haze);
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
      dark.copy(color).lerp(haze(cool, middle.copy(p).normalize(), air), thick).toArray(colors, v * 3);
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
function cloudMesh(look: Look) {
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
  const mesh = new THREE.Mesh(g, screenMaterial({
    map: texture, color: screenColor(look.clouds), transparent: true, opacity: look.cloudOpacity, depthWrite: false,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
