import * as THREE from 'three';
import { merge } from './shapes';

/** Colours of one racer. Everything else about the model is shared. */
export interface Outfit {
  jacket: number;
  /** Shoulders, cuffs and the brim of the hat. */
  trim: number;
  pants: number;
  hat: number;
  /** Scarf, backpack straps and goggle frame. */
  accent: number;
  pack: number;
  skis: number;
}

export const DEFAULT_OUTFIT: Readonly<Outfit> = {
  jacket: 0xf2404f,
  trim: 0xfff1df,
  pants: 0x2c3f78,
  hat: 0x2b7bf0,
  accent: 0xffc42b,
  pack: 0x24407c,
  skis: 0xffc42b,
};

/** One outfit for every place in the race, chosen to be told apart at a glance. */
export const OUTFITS: readonly Readonly<Outfit>[] = [
  DEFAULT_OUTFIT,
  { jacket: 0x10b3a3, trim: 0xf4fffb, pants: 0x4b3a86, hat: 0xff7a2f, accent: 0xff9fc4, pack: 0x3d2f73, skis: 0xff7a2f },
  { jacket: 0xffbf1f, trim: 0xfffbe8, pants: 0x1f5d5a, hat: 0xe23b4a, accent: 0x2f8df2, pack: 0x1d4a52, skis: 0x2f8df2 },
  { jacket: 0x8b52ee, trim: 0xf6efff, pants: 0x2b2f55, hat: 0xffd23a, accent: 0x58dcbf, pack: 0x3a2a75, skis: 0x58dcbf },
  { jacket: 0x55b83f, trim: 0xfff6e0, pants: 0x6a4030, hat: 0xfff1df, accent: 0xff5638, pack: 0x4d3226, skis: 0xfff1df },
  { jacket: 0xff74b8, trim: 0xffffff, pants: 0x2a6f9e, hat: 0x5a35bb, accent: 0xb9f04a, pack: 0x274f84, skis: 0xb9f04a },
  { jacket: 0x2f6df0, trim: 0xffffff, pants: 0xd9dfee, hat: 0xffffff, accent: 0xffc42b, pack: 0x1c3d94, skis: 0xffc42b },
  { jacket: 0xf4f6ff, trim: 0x22315c, pants: 0xc23434, hat: 0x22315c, accent: 0xff5638, pack: 0x8a2430, skis: 0xff5638 },
  { jacket: 0x2b3047, trim: 0x7df9ff, pants: 0x3f4668, hat: 0x7df9ff, accent: 0x7df9ff, pack: 0x191d30, skis: 0x7df9ff },
  { jacket: 0xff7a1f, trim: 0xfff3dc, pants: 0x27344f, hat: 0x55b83f, accent: 0xfff3dc, pack: 0x8c3f0f, skis: 0x55b83f },
  { jacket: 0x8a5a33, trim: 0xffe9c4, pants: 0x3a5a3a, hat: 0xff74b8, accent: 0xffe08a, pack: 0x4e3018, skis: 0xff74b8 },
  { jacket: 0xb8f03c, trim: 0x26331a, pants: 0x4a2f7a, hat: 0x2b3047, accent: 0xe23b4a, pack: 0x55761a, skis: 0xe23b4a },
];

const FIXED = {
  skin: 0xffc49a,
  hair: 0xa84f2a,
  dark: 0x262c3f,
  white: 0xfffaf2,
  metal: 0xc9d4e8,
  lens: 0xff8a3a,
  shine: 0xffd9a0,
  blush: 0xff9c86,
} as const;

type Paint = keyof Outfit | keyof typeof FIXED;
const PAINTS = [...Object.keys(DEFAULT_OUTFIT), ...Object.keys(FIXED)] as Paint[];

/** Measures shared by the model and its poses, in metres before the overall scale. */
export const BODY = {
  hipHeight: 0.8,
  hipSide: 0.135,
  thigh: 0.27,
  shin: 0.27,
  /** Where the shin meets the boot, above the snow. */
  ankle: 0.27,
  shoulderHeight: 0.47,
  shoulderSide: 0.285,
  upperArm: 0.24,
  foreArm: 0.25,
  neck: 0.6,
  scarfStep: 0.17,
} as const;

/** The bones, in the order of the skin indices. */
export const BONES = [
  'torso', 'head', 'hat', 'pom',
  'upperArmL', 'upperArmR', 'foreArmL', 'foreArmR', 'poleL', 'poleR',
  'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR', 'skiL', 'skiR',
  'scarf0', 'scarf1', 'scarf2', 'scarf3',
] as const;
export type BoneName = (typeof BONES)[number];
export const SCARF: readonly BoneName[] = ['scarf0', 'scarf1', 'scarf2', 'scarf3'];

const PARENTS: Partial<Record<BoneName, BoneName>> = {
  // The hat and skis have bones of their own so that they can fly off.
  head: 'torso', hat: 'head', pom: 'hat', skiL: 'footL', skiR: 'footR', scarf0: 'torso', scarf1: 'scarf0', scarf2: 'scarf1', scarf3: 'scarf2',
};

/** Rest position of every bone in the space of the whole figure, feet on the origin. */
function restPosition(name: BoneName): [number, number, number] {
  const side = name.endsWith('L') ? -1 : 1;
  const shoulder = BODY.hipHeight + BODY.shoulderHeight;
  if (name.startsWith('upperArm')) return [side * BODY.shoulderSide, shoulder, 0];
  if (name.startsWith('foreArm')) return [side * BODY.shoulderSide, shoulder - BODY.upperArm, 0];
  if (name.startsWith('pole')) return [side * BODY.shoulderSide, shoulder - BODY.upperArm - BODY.foreArm, 0];
  if (name.startsWith('thigh')) return [side * BODY.hipSide, BODY.hipHeight, 0];
  if (name.startsWith('shin')) return [side * BODY.hipSide, BODY.hipHeight - BODY.thigh, 0];
  if (name.startsWith('foot') || name.startsWith('ski')) return [side * BODY.hipSide, 0, 0];
  if (name.startsWith('scarf')) {
    return [-0.07, BODY.hipHeight + BODY.neck - 0.03, 0.2 + Number(name[5]) * BODY.scarfStep];
  }
  if (name === 'head') return [0, BODY.hipHeight + BODY.neck, 0];
  if (name === 'hat') return [0, BODY.hipHeight + BODY.neck + 0.33, 0];
  if (name === 'pom') return [0, BODY.hipHeight + BODY.neck + 0.6, 0.035];
  return [0, BODY.hipHeight, 0];
}

/** One ellipse of a lofted shape. */
interface Ring {
  y: number;
  r: number;
  /** Depth, if not round. */
  rz?: number;
  z?: number;
  paint?: Paint;
  /** Darkens creases and hidden corners. */
  shade?: number;
}

type Part = THREE.BufferGeometry;

/** Paint and shading are stored per vertex, so that an outfit only needs new colours. */
function dress(g: Part, paint: Paint, shade = 1): Part {
  g.deleteAttribute('uv');
  const count = g.getAttribute('position').count;
  if (!g.index) g.setIndex([...Array(count).keys()]);
  const style = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    style[i * 2] = PAINTS.indexOf(paint);
    style[i * 2 + 1] = shade;
  }
  g.setAttribute('style', new THREE.BufferAttribute(style, 2));
  return g;
}

/** Skins ellipses from bottom to top into one smooth closed shape. */
function loft(rings: Ring[], paint: Paint, segments = 9): Part {
  const positions: number[] = [];
  const style: number[] = [];
  const index: number[] = [];
  let current = paint;
  let rows = 0;
  const addRing = (ring: Ring) => {
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      positions.push(Math.sin(a) * ring.r, ring.y, Math.cos(a) * (ring.rz ?? ring.r) + (ring.z ?? 0));
      style.push(PAINTS.indexOf(current), ring.shade ?? 1);
    }
    rows++;
  };
  rings.forEach((ring, i) => {
    if (i > 0 && (ring.paint ?? paint) !== current) {
      // A sharp change of colour: the same ring again in the new one.
      current = ring.paint ?? paint;
      addRing({ ...rings[i - 1], shade: ring.shade });
    }
    current = ring.paint ?? paint;
    addRing(ring);
    if (i === 0) return;
    const top = (rows - 1) * segments;
    const bottom = top - segments;
    for (let s = 0; s < segments; s++) {
      const t = (s + 1) % segments;
      index.push(bottom + s, bottom + t, top + s, bottom + t, top + t, top + s);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  g.setAttribute('style', new THREE.Float32BufferAttribute(style, 2));
  return g;
}

/** A box with rounded edges: a sphere pushed out towards the corners. */
function pillow(w: number, h: number, d: number, paint: Paint, round = 3.2, detail = 10): Part {
  const g = new THREE.SphereGeometry(1, detail, Math.max(5, detail - 4));
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const k = (Math.abs(x) ** round + Math.abs(y) ** round + Math.abs(z) ** round) ** (-1 / round);
    p.setXYZ(i, (x * k * w) / 2, (y * k * h) / 2, (z * k * d) / 2);
  }
  g.computeVertexNormals();
  return dress(g, paint);
}

const ball = (r: number, paint: Paint, w = 8, h = 6) => dress(new THREE.SphereGeometry(r, w, h), paint);

/** Binds a whole part to one bone. */
function attach(g: Part, bone: BoneName): Part {
  return blend(g, bone, bone, () => 0);
}

/** Binds a part to two bones, so that it bends smoothly where they meet. */
function blend(g: Part, a: BoneName, b: BoneName, towardsB: (p: THREE.Vector3) => number): Part {
  const position = g.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  const p = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    const w = Math.min(1, Math.max(0, towardsB(p.fromBufferAttribute(position, i))));
    indices[i * 4] = BONES.indexOf(a);
    indices[i * 4 + 1] = BONES.indexOf(b);
    weights[i * 4] = 1 - w;
    weights[i * 4 + 1] = w;
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(indices, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  return g;
}

function skiPart(): Part {
  // Cross-sections from tail to tip: position, half width, height of the sole.
  const sections: [number, number, number, Paint][] = [
    [0.88, 0.002, 0.045, 'jacket'], [0.865, 0.05, 0.035, 'jacket'], [0.81, 0.084, 0.018, 'jacket'],
    [0.62, 0.09, 0.012, 'jacket'],
    [0.6, 0.09, 0.012, 'skis'], [0.1, 0.075, 0.012, 'skis'], [-0.4, 0.084, 0.012, 'skis'],
    [-0.66, 0.095, 0.012, 'white'], [-0.7, 0.097, 0.013, 'jacket'], [-0.92, 0.102, 0.035, 'jacket'],
    [-1.06, 0.098, 0.09, 'jacket'], [-1.16, 0.084, 0.15, 'jacket'], [-1.22, 0.058, 0.195, 'jacket'],
    [-1.25, 0.03, 0.218, 'jacket'], [-1.258, 0.002, 0.224, 'jacket'],
  ];
  const parts: Part[] = [];
  const thick = 0.042;
  sections.slice(1).forEach((b, i) => {
    const a = sections[i];
    const strip = (x: (w: number) => [number, number], ya: number, yb: number, paint: Paint, shade: number) => {
      const [l0, r0] = x(a[1]);
      const [l1, r1] = x(b[1]);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([
        l0, a[2] + ya, a[0], r0, a[2] + yb, a[0], l1, b[2] + ya, b[0], r1, b[2] + yb, b[0],
      ], 3));
      g.setIndex([0, 1, 2, 1, 3, 2]);
      g.computeVertexNormals();
      parts.push(dress(g, paint, shade));
    };
    strip((w) => [-w, 0], thick * 0.7, thick, b[3], 1);
    strip((w) => [0, w], thick, thick * 0.7, b[3], 0.94);
    strip((w) => [w, w], thick * 0.7, 0, 'dark', 1);
    strip((w) => [-w, -w], 0, thick * 0.7, 'dark', 1);
    // The sole is what the player sees in every flip.
    strip((w) => [w, -w], 0, 0, b[3] === 'jacket' ? 'jacket' : 'white', 1);
  });
  return merge(parts);
}

function bootPart(): Part {
  return merge([
    pillow(0.17, 0.09, 0.42, 'dark', 5, 6).translate(0, 0.09, -0.02),
    loft([
      { y: 0.09, r: 0.085, rz: 0.19, z: -0.03, shade: 0.8 },
      { y: 0.15, r: 0.1, rz: 0.2, z: -0.03 },
      { y: 0.21, r: 0.105, rz: 0.165, z: 0.0 },
      { y: 0.27, r: 0.112, rz: 0.135, z: 0.015 },
      { y: 0.305, r: 0.118, rz: 0.138, z: 0.012 },
      { y: 0.32, r: 0.124, rz: 0.142, z: 0.01, paint: 'trim' },
      { y: 0.365, r: 0.122, rz: 0.138, z: 0.005, paint: 'trim' },
      { y: 0.4, r: 0.08, rz: 0.09, paint: 'trim', shade: 0.7 },
      ], 'hat'),
    pillow(0.225, 0.04, 0.09, 'dark', 4, 6).translate(0, 0.26, -0.115),
  ]);
}

function legParts(side: 'L' | 'R'): Part[] {
  const s = side === 'L' ? -1 : 1;
  const x = s * BODY.hipSide;
  const knee = BODY.hipHeight - BODY.thigh;
  const leg = loft([
    { y: 0.36, r: 0.11, rz: 0.12, shade: 0.6 },
    { y: 0.35, r: 0.15, rz: 0.162, shade: 0.85 },
    { y: 0.4, r: 0.156, rz: 0.166 },
    { y: 0.45, r: 0.142, rz: 0.15, shade: 0.93 },
    { y: knee - 0.03, r: 0.14, rz: 0.15 },
    { y: knee + 0.04, r: 0.146, rz: 0.155 },
    { y: 0.66, r: 0.158, rz: 0.17 },
    { y: 0.75, r: 0.165, rz: 0.19, shade: 0.92 },
    { y: 0.84, r: 0.15, rz: 0.18, shade: 0.7 },
  ], 'pants').translate(x, 0, 0);
  return [
    blend(leg, `shin${side}`, `thigh${side}`, (p) => (p.y - knee + 0.06) / 0.12),
    attach(bootPart().translate(x, 0, 0), `foot${side}`),
    attach(skiPart().translate(x, 0, 0), `ski${side}`),
  ];
}

function armParts(side: 'L' | 'R'): Part[] {
  const s = side === 'L' ? -1 : 1;
  const x = s * BODY.shoulderSide;
  const top = BODY.hipHeight + BODY.shoulderHeight;
  const elbow = top - BODY.upperArm;
  const hand = elbow - BODY.foreArm;
  const sleeve = loft([
    { y: hand + 0.05, r: 0.07, shade: 0.7, paint: 'trim' },
    { y: hand + 0.06, r: 0.094, paint: 'trim', shade: 0.94 },
    { y: hand + 0.11, r: 0.096, paint: 'trim' },
    { y: hand + 0.12, r: 0.1, shade: 0.86 },
    { y: hand + 0.18, r: 0.118 },
    { y: elbow - 0.025, r: 0.108, shade: 0.84 },
    { y: elbow + 0.05, r: 0.128 },
    { y: elbow + 0.18, r: 0.137 },
    { y: top + 0.05, r: 0.118 },
    { y: top + 0.1, r: 0.05 },
  ], 'jacket').translate(x, 0, 0);
  const mitten = merge([
    pillow(0.15, 0.18, 0.17, 'dark', 2.6, 8).translate(x, hand - 0.01, 0),
    pillow(0.065, 0.12, 0.075, 'dark', 2.4, 6).translate(x - s * 0.06, hand + 0.015, -0.085),
  ]);
  const cylinder = (r0: number, r1: number, h: number, sides: number) => new THREE.CylinderGeometry(r0, r1, h, sides);
  const pole = merge([
    dress(cylinder(0.026, 0.024, 0.2, 5), 'dark').translate(x, hand + 0.04, 0),
    ball(0.034, 'accent', 6, 4).translate(x, hand + 0.145, 0),
    dress(cylinder(0.016, 0.016, 0.3, 4), 'accent').translate(x, hand - 0.2, 0),
    dress(cylinder(0.016, 0.011, 0.52, 4), 'metal').translate(x, hand - 0.6, 0),
    dress(cylinder(0.02, 0.066, 0.03, 7), 'accent').translate(x, hand - 0.79, 0),
  ]);
  return [
    blend(sleeve, `foreArm${side}`, `upperArm${side}`, (p) => (p.y - elbow + 0.05) / 0.1),
    attach(mitten, `foreArm${side}`),
    attach(pole, `pole${side}`),
  ];
}

/** Puffy quilting: rolls of padding with a dark seam between them. */
function jacketPart(): Part {
  const rings: Ring[] = [
    { y: -0.1, r: 0.01, rz: 0.01, paint: 'pants', shade: 0.6 },
    { y: -0.1, r: 0.25, rz: 0.21, paint: 'pants', shade: 0.6 },
    { y: -0.13, r: 0.275, rz: 0.235, shade: 0.72 },
    { y: -0.075, r: 0.292, rz: 0.25, shade: 0.9 },
  ];
  const rolls: [number, number, number][] = [
    [-0.07, 0.29, 0.25], [0.065, 0.318, 0.272], [0.2, 0.332, 0.28], [0.335, 0.325, 0.265], [0.46, 0.255, 0.22],
  ];
  rolls.slice(1).forEach(([y1, r1, z1], i) => {
    const [y0, r0, z0] = rolls[i];
    const paint: Paint = i === 3 ? 'trim' : 'jacket';
    const at = (t: number, puff: number, shade: number) =>
      rings.push({
        y: y0 + (y1 - y0) * t, r: r0 + (r1 - r0) * t + puff, rz: z0 + (z1 - z0) * t + puff, paint, shade,
      });
    at(0.04, -0.008, 0.72);
    at(0.32, 0.019, 1);
    at(0.78, 0.017, 1);
  });
  rings.push(
    { y: 0.49, r: 0.2, rz: 0.18, paint: 'trim', shade: 0.9 },
    { y: 0.52, r: 0.16, rz: 0.15, paint: 'jacket', shade: 0.8 },
    { y: 0.61, r: 0.165, rz: 0.155, paint: 'jacket', shade: 0.8 },
  );
  return loft(rings, 'jacket', 14);
}

function torsoParts(): Part[] {
  const strap = (s: number) => {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.2, 0.06, -0.24), new THREE.Vector3(s * 0.19, 0.3, -0.27),
      new THREE.Vector3(s * 0.17, 0.46, -0.14), new THREE.Vector3(s * 0.16, 0.49, 0.06),
      new THREE.Vector3(s * 0.15, 0.4, 0.24),
    ]);
    return dress(new THREE.TubeGeometry(curve, 6, 0.03, 4), 'accent');
  };
  const pack = merge([
    pillow(0.4, 0.4, 0.22, 'pack', 3.4, 10).translate(0, 0.21, 0.335),
    pillow(0.42, 0.13, 0.26, 'accent', 3, 10).translate(0, 0.385, 0.33),
    pillow(0.27, 0.17, 0.1, 'pack', 3.4, 8).translate(0, 0.13, 0.425),
    pillow(0.28, 0.025, 0.03, 'accent', 3, 6).translate(0, 0.2, 0.47),
    // A rolled-up blanket on the bottom.
    dress(new THREE.CapsuleGeometry(0.075, 0.3, 2, 8), 'trim').rotateZ(Math.PI / 2).translate(0, -0.03, 0.33),
    pillow(0.035, 0.17, 0.17, 'accent', 3, 6).translate(-0.12, -0.03, 0.33),
    pillow(0.035, 0.17, 0.17, 'accent', 3, 6).translate(0.12, -0.03, 0.33),
  ]);
  const wrap = merge([
    dress(new THREE.TorusGeometry(0.165, 0.062, 6, 12), 'accent').rotateX(Math.PI / 2 - 0.12).scale(1, 1, 0.98)
      .translate(0, 0.565, 0),
    pillow(0.15, 0.13, 0.11, 'accent', 2.6, 8).translate(-0.07, 0.56, 0.18),
  ]);
  const zip = pillow(0.03, 0.5, 0.03, 'trim', 4, 6).translate(0, 0.2, -0.29);
  // The seat: the player looks straight at it in every tuck.
  const seat = merge([-1, 1].map((s) => pillow(0.4, 0.33, 0.45, 'pants', 2.5, 10).translate(s * 0.07, -0.115, 0.03)));
  return [jacketPart(), seat, pack, strap(-1), strap(1), wrap, zip].map((p) =>
    attach(p.translate(0, BODY.hipHeight, 0), 'torso'),
  );
}

function headParts(): Part[] {
  // All of it above the neck joint; the face looks along -z.
  const c = 0.25;
  const face = merge([
    dress(new THREE.SphereGeometry(0.265, 12, 8), 'skin').scale(1.04, 1, 0.98).translate(0, c, 0),
    ball(0.05, 'blush', 6, 5).scale(1, 0.9, 0.9).translate(0, c - 0.055, -0.265),
    ball(0.055, 'skin', 6, 4).scale(0.6, 1, 0.8).translate(-0.272, c - 0.05, 0.02),
    ball(0.055, 'skin', 6, 4).scale(0.6, 1, 0.8).translate(0.272, c - 0.05, 0.02),
  ]);
  // Hair peeking out from under the hat.
  const hair = dress(new THREE.SphereGeometry(0.278, 12, 3, 0, Math.PI, Math.PI * 0.42, Math.PI * 0.27), 'hair')
    .translate(0, c, 0.008);
  // Only seen when the hat has flown off.
  const mop = dress(new THREE.SphereGeometry(0.272, 9, 3, 0, Math.PI * 2, 0, Math.PI * 0.37), 'hair')
    .translate(0, c, 0);
  const lens = new THREE.SphereGeometry(0.29, 12, 3, Math.PI * 1.12, Math.PI * 0.76, Math.PI * 0.39, Math.PI * 0.17);
  const frame = new THREE.SphereGeometry(0.282, 12, 3, Math.PI * 1.06, Math.PI * 0.88, Math.PI * 0.35, Math.PI * 0.25);
  const goggles = merge([
    dress(frame, 'dark').translate(0, c - 0.005, -0.005),
    dress(lens, 'lens').translate(0, c - 0.003, -0.01),
    ball(0.05, 'shine', 6, 4).scale(1.6, 0.5, 0.35).rotateY(0.38).translate(-0.11, c + 0.045, -0.272),
    // The strap runs round the back of the head, just under the hat.
    dress(new THREE.CylinderGeometry(0.289, 0.285, 0.055, 16, 1, true), 'accent').translate(0, c - 0.022, 0.004),
  ]);
  return [face, hair, mop, goggles].map((p) => attach(p.translate(0, BODY.hipHeight + BODY.neck, 0), 'head'));
}

/** The default hat. Others can replace it: anything that covers the head from here up. */
function beanieParts(): Part[] {
  const rings: Ring[] = [
    { y: 0.3, r: 0.26, rz: 0.255, paint: 'trim', shade: 0.7 },
    { y: 0.29, r: 0.306, rz: 0.298, paint: 'trim', shade: 0.9 },
    { y: 0.33, r: 0.32, rz: 0.313, paint: 'trim' },
    { y: 0.385, r: 0.306, rz: 0.299, paint: 'trim', shade: 0.95 },
    { y: 0.39, r: 0.285, rz: 0.279, shade: 0.72 },
    { y: 0.42, r: 0.288, rz: 0.282 },
    { y: 0.475, r: 0.256, rz: 0.252, z: 0.006 },
    { y: 0.48, r: 0.254, rz: 0.25, z: 0.006, paint: 'accent' },
    { y: 0.515, r: 0.222, rz: 0.22, z: 0.012, paint: 'accent' },
    { y: 0.52, r: 0.218, rz: 0.216, z: 0.012 },
    { y: 0.57, r: 0.14, rz: 0.14, z: 0.024 },
    { y: 0.6, r: 0.04, rz: 0.04, z: 0.032 },
  ];
  const beanie = loft(rings, 'hat', 16).rotateX(0.1).translate(0, -0.005, 0);
  // Knitted ribs around the brim.
  const p = beanie.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0.45 || Math.hypot(p.getX(i), p.getZ(i)) < 0.29) continue;
    const k = 1 + (i % 2 ? 0.022 : -0.012);
    p.setX(i, p.getX(i) * k);
    p.setZ(i, p.getZ(i) * k);
  }
  const pom = new THREE.IcosahedronGeometry(0.125, 1);
  const q = pom.getAttribute('position');
  for (let i = 0; i < q.count; i++) {
    const [x, y, z] = [q.getX(i), q.getY(i), q.getZ(i)];
    const k = 1 + 0.11 * Math.sin(x * 71 + 1) * Math.sin(y * 67) * Math.sin(z * 73 + 2);
    q.setXYZ(i, x * k, y * k, z * k);
  }
  const y = BODY.hipHeight + BODY.neck;
  return [
    attach(beanie.translate(0, y, 0), 'hat'),
    attach(dress(pom, 'white').translate(0, y + 0.66, 0.035), 'pom'),
  ];
}

function scarfPart(): Part {
  const [x, y, z0] = restPosition('scarf0');
  const steps = 8;
  const rings: Ring[] = [];
  const long = BODY.scarfStep * SCARF.length;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    rings.push({
      y: t * long, r: 0.062 + t * 0.03, rz: 0.02,
      paint: i === steps || i === steps - 2 ? 'trim' : 'accent', shade: 0.94 + 0.06 * (i % 2),
    });
  }
  rings.push({ y: long + 0.002, r: 0.02, rz: 0.01, paint: 'trim' });
  const g = loft(rings, 'accent', 6).rotateX(Math.PI / 2).translate(x, y, z0);
  // Every ring is shared by the two scarf bones around it.
  const position = g.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    const along = Math.max(0, (position.getZ(i) - z0) / BODY.scarfStep - 0.5);
    const first = Math.min(SCARF.length - 1, Math.floor(along));
    const second = Math.min(SCARF.length - 1, first + 1);
    const w = first === second ? 0 : along - first;
    indices.set([BONES.indexOf(SCARF[first]), BONES.indexOf(SCARF[second])], i * 4);
    weights.set([1 - w, w], i * 4);
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(indices, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  return g;
}

let shared: { geometry: THREE.BufferGeometry; material: THREE.Material; inverses: THREE.Matrix4[] } | null = null;
const dressed = new Map<string, THREE.BufferGeometry>();

function sharedParts() {
  if (shared) return shared;
  const geometry = merge([
    ...torsoParts(), ...headParts(), ...beanieParts(), scarfPart(),
    ...armParts('L'), ...armParts('R'), ...legParts('L'), ...legParts('R'),
  ]);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 3);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    // The camera sees the shaded side most of the time. A soft light from the
    // camera shows the shapes, and a rim lifts the figure off the snow.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      /* glsl */ `#include <lights_fragment_end>
  float facing = saturate(dot(normal, normalize(vViewPosition)));
  float rim = 1.0 - facing;
  rim *= rim * rim;
  reflectedLight.directDiffuse += diffuseColor.rgb * 0.16 * facing * facing;
  reflectedLight.directDiffuse += vec3(1.0, 0.9, 0.76) * rim * (0.2 + 0.35 * saturate(normal.y - normal.x * 0.8));`,
    );
  };
  const inverses = BONES.map((name) => {
    const [x, y, z] = restPosition(name);
    return new THREE.Matrix4().makeTranslation(-x, -y, -z);
  });
  return (shared = { geometry, material, inverses });
}

/** The shared shape in one outfit's colours. Same outfit, same geometry. */
function dressedGeometry(outfit: Outfit): THREE.BufferGeometry {
  const key = Object.values(outfit).join();
  const known = dressed.get(key);
  if (known) return known;
  const base = sharedParts().geometry;
  const style = base.getAttribute('style');
  const colors = new Uint16Array(style.count * 3);
  const looks = { ...FIXED, ...outfit };
  const palette = PAINTS.map((paint) => new THREE.Color(looks[paint]));
  const c = new THREE.Color();
  for (let i = 0; i < style.count; i++) {
    c.copy(palette[style.getX(i)]).multiplyScalar(style.getY(i));
    colors.set([c.r, c.g, c.b].map((v) => Math.round(Math.min(1, v) * 65535)), i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(base.index);
  for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) g.setAttribute(name, base.getAttribute(name));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  g.boundingSphere = base.boundingSphere;
  dressed.set(key, g);
  return g;
}

/** A skier in its rest pose: one mesh, one draw call. Move the bones to pose it. */
export function buildSkier(outfit: Outfit): { mesh: THREE.SkinnedMesh; bones: Record<BoneName, THREE.Bone> } {
  const { material, inverses } = sharedParts();
  const mesh = new THREE.SkinnedMesh(dressedGeometry(outfit), material);
  mesh.boundingSphere = mesh.geometry.boundingSphere;
  const bones = {} as Record<BoneName, THREE.Bone>;
  for (const name of BONES) {
    const bone = (bones[name] = new THREE.Bone());
    bone.position.set(...restPosition(name));
    const parent = PARENTS[name];
    if (parent) {
      const from = restPosition(parent);
      bone.position.sub(new THREE.Vector3(...from));
      bones[parent].add(bone);
    } else mesh.add(bone);
  }
  mesh.bind(new THREE.Skeleton(BONES.map((name) => bones[name]), inverses), new THREE.Matrix4());
  return { mesh, bones };
}
