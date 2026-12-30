import * as THREE from 'three';
import type { RaceContext, RaceViewPart } from '../contracts';
import { clamp, ease, smoothstep } from '../sim/math';
import { Items } from '../sim/items';
import { BLAST_RADIUS, MOST_MISSILES, type Missile } from '../sim/missile';
import { softDisc } from './avalancheView';
import type { Stage } from './raceView';
import { disposeTree } from './resources';
import { merge, paint } from './shapes';

/** Puffs of smoke and fire in the air at once. The oldest make room for new ones. */
const PUFFS = 170;
/** Metres between two puffs of the trail, and at most so many in one frame. */
const PUFF_STEP = 2.1;
const MOST_STEPS = 8;
/** Smoke this close to the camera is left out, and is full-sized from the second one on (m): riders have to see. */
const CLEAR = [9, 17] as const;
/** Seconds a ring runs outwards, and a dark spot stays on the snow. */
const RING_TIME = 0.4;
const SPOT_TIME = 4;
/** Seconds before it arrives from which a ring on the snow shows how far the explosion will reach. */
const MARK_TIME = 1.8;
const STEP = 256;
const UP = new THREE.Vector3(0, 1, 0);
const AHEAD = new THREE.Vector3(0, 0, -1);

type Tones = readonly [at: number, color: THREE.Color][];
const tones = (...list: [at: number, color: number][]): Tones => list.map(([at, color]) => [at, new THREE.Color(color)]);
/** Colours of a puff over its life. */
const SMOKE = tones([0, 0xffd34d], [0.07, 0xff7a4a], [0.17, 0xfff6e8], [1, 0xb9cdf0]);
const NIGHT_SMOKE = tones([0, 0xffd34d], [0.07, 0xff7a4a], [0.17, 0xb9c2ea], [1, 0x7284c4]);
const FIRE = tones([0, 0xfffbe0], [0.16, 0xffe14d], [0.34, 0xff9a2e], [0.52, 0xff5638], [0.72, 0xffc2ac], [1, 0xc3d0ee]);
const FLASH = tones([0, 0xffffff], [1, 0xffe98a]);
const RING = new THREE.Color(0xffffff);
const MARK = new THREE.Color(0xff2f56);

function toneAt(list: Tones, t: number, out: THREE.Color) {
  let i = 1;
  while (i < list.length - 1 && list[i][0] < t) i++;
  const [from, a] = list[i - 1];
  const [to, b] = list[i];
  return out.lerpColors(a, b, clamp((t - from) / (to - from), 0, 1));
}

interface Puff {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  age: number;
  life: number;
  tones: Tones;
}

/** What is remembered of a missile from frame to frame. */
interface Seen {
  id: number;
  live: boolean;
  blastAt: number;
  at: THREE.Vector3;
  /** Where the last puff was left. */
  puff: THREE.Vector3;
  way: THREE.Vector3;
  bank: number;
}

/** Missiles with their flames, smoke and explosions. One draw call for each kind of thing, none without missiles. */
export class MissileView implements RaceViewPart {
  private readonly root = new THREE.Group();
  private readonly bodies: THREE.InstancedMesh;
  private readonly flames: THREE.InstancedMesh;
  private readonly smoke: THREE.InstancedMesh;
  private readonly rings: THREE.InstancedMesh;
  private readonly spots: THREE.InstancedMesh;
  private readonly meshes: THREE.InstancedMesh[];

  private readonly puffs: Puff[] = Array.from({ length: PUFFS }, () => ({
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, age: 1, life: 0, tones: SMOKE,
  }));
  private nextPuff = 0;
  private readonly look: Tones;
  private seen: Seen[] = [];
  private items: Items | null = null;
  /** The race's clock, but smooth. */
  private time = 0;
  private lastTime = 0;

  private readonly now = new THREE.Vector3();
  private readonly way = new THREE.Vector3();
  private readonly spot = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly roll = new THREE.Quaternion();
  private readonly size = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly still = { x: 0, y: 3, z: 0 };

  constructor(private readonly stage: Stage) {
    const most = stage.characters.length * MOST_MISSILES;
    const make = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number, isColored = false) => {
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (isColored) {
        // From the start, or the material would be compiled a second time.
        for (let i = 0; i < count; i++) mesh.setColorAt(i, RING);
        mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      }
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      return mesh;
    };
    const onSnow = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 };
    this.bodies = make(missileGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), most);
    this.flames = make(flameGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), most);
    this.smoke = make(puffGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), PUFFS, true);
    this.look = stage.isNight ? NIGHT_SMOKE : SMOKE;
    this.rings = make(new THREE.RingGeometry(0.86, 1, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      ...onSnow, opacity: 0.8,
    }), most * 2, true);
    this.rings.renderOrder = 3;
    this.spots = make(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      ...onSnow, map: softDisc(), color: 0x1d3f78, opacity: 0.6,
    }), most * 2);
    this.spots.renderOrder = 2;
    this.meshes = [this.bodies, this.flames, this.smoke, this.rings, this.spots];
    stage.scene.add(this.root);
  }

  start(ctx: RaceContext) {
    this.items = ctx.items.includes('missile') ? ctx.system(Items) : null;
    this.root.visible = this.items !== null;
    this.time = this.lastTime = ctx.time;
    this.seen = (this.items?.missiles ?? []).map(() => ({
      id: 0, live: false, blastAt: -Infinity, at: new THREE.Vector3(), puff: new THREE.Vector3(), way: new THREE.Vector3(), bank: 0,
    }));
    for (const puff of this.puffs) puff.life = 0;
  }

  frame(ctx: RaceContext, dt: number) {
    const { items } = this;
    if (!items) return;
    // As in ItemView: follow the race's clock smoothly, and stand still in a pause.
    const before = this.time;
    if (ctx.time !== this.lastTime) {
      this.time += dt;
      const off = ctx.time - this.time;
      this.time += Math.abs(off) > 0.1 ? off : off * 0.1;
      this.lastTime = ctx.time;
    }
    const step = clamp(this.time - before, 0, 0.1);
    // Small numbers for the graphics chip.
    const { x, y, z } = this.stage.camera.position;
    this.root.position.set(x, y, z).divideScalar(STEP).round().multiplyScalar(STEP);
    for (const mesh of this.meshes) mesh.count = 0;
    for (let i = 0; i < items.missiles.length; i++) {
      if (items.missiles[i].live) this.drawFlight(ctx, items.missiles[i], this.seen[i], step);
      else this.drawBlast(ctx, items.missiles[i], this.seen[i]);
      this.seen[i].live = items.missiles[i].live;
    }
    this.drawPuffs(step);
    for (const mesh of this.meshes) {
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose() {
    this.root.removeFromParent();
    disposeTree(this.root);
  }

  private add(mesh: THREE.InstancedMesh, at: Readonly<THREE.Vector3Like>, color?: THREE.Color) {
    const { root, spot, size, turn } = this;
    spot.set(at.x, at.y, at.z).sub(root.position);
    if (color) mesh.setColorAt(mesh.count, color);
    mesh.setMatrixAt(mesh.count++, this.matrix.compose(spot, turn, size));
  }

  private drawFlight(ctx: RaceContext, m: Missile, seen: Seen, dt: number) {
    const { track } = ctx;
    const { now, way, turn, roll } = this;
    // Between two ticks, like everything else that moves.
    const d = m.d + m.speed * clamp(this.time - ctx.time, -0.02, 0.02);
    now.set(track.centerX(d) + m.u, m.y, -d);
    if (!seen.live || seen.id !== m.id) {
      seen.id = m.id;
      seen.at.copy(now);
      seen.puff.copy(now);
      seen.way.set(track.centerX(d + 1) - track.centerX(d), 0.25, -1).normalize();
      seen.bank = 0;
      for (let i = 0; i < 9; i++) this.puff(now, 7, 0.32, 0.45, this.look);
    }

    // The nose follows the flight, and it leans into its turns.
    way.subVectors(now, seen.at);
    const moved = way.length();
    if (moved > 0.05) {
      way.divideScalar(moved);
      const side = seen.way.x;
      seen.way.lerp(way, ease(12, dt)).normalize();
      if (dt > 0) seen.bank += (clamp(((seen.way.x - side) / dt) * 1.6, -1.1, 1.1) - seen.bank) * ease(6, dt);
    }
    seen.at.copy(now);
    const wobble = Math.sin(this.time * 17 + m.id) * 0.12;
    turn.setFromUnitVectors(AHEAD, seen.way).multiply(roll.setFromAxisAngle(AHEAD, seen.bank + wobble));

    // It pops out small, and swells a little just before it goes off.
    const grown = Math.min(1, 0.35 + m.age * 4) * (1 + 0.14 * smoothstep(0.5, 0, m.left) * Math.sin(this.time * 45));
    this.size.setScalar(grown);
    this.add(this.bodies, now);
    const flicker = 0.85 + 0.2 * Math.sin(this.time * 71) + 0.15 * Math.sin(this.time * 113 + 1);
    this.size.set(grown * (1.15 - flicker * 0.15), grown * (1.15 - flicker * 0.15), grown * flicker);
    this.add(this.flames, now);

    // Puffs at even distances, whatever the frame rate.
    way.subVectors(now, seen.puff);
    const gap = way.length();
    const steps = Math.min(MOST_STEPS, Math.floor(gap / PUFF_STEP));
    if (steps > 0) {
      way.multiplyScalar(gap > MOST_STEPS * PUFF_STEP ? 1 / steps : PUFF_STEP / gap);
      for (let i = 0; i < steps; i++) {
        seen.puff.add(way);
        this.normal.copy(seen.puff).addScaledVector(seen.way, -2.6);
        this.puff(this.normal, 0.9, 0.42, 0.85, this.look);
      }
    }

    const snow = m.y - m.up;
    this.lieOn(ctx, now.x, now.z);
    this.size.setScalar(1.1);
    this.add(this.spots, now.set(now.x, snow + 0.08, now.z));

    // Everybody can see whom it is after, and how close is too close.
    const target = m.target === null ? null : ctx.racers[m.target];
    if (!target || m.left > MARK_TIME) return;
    const { pose } = target;
    const close = smoothstep(MARK_TIME, MARK_TIME - 0.35, m.left);
    this.lieOn(ctx, pose.x, pose.z);
    this.size.setScalar(BLAST_RADIUS * (1.7 - 0.7 * close + 0.05 * Math.sin(this.time * 22)));
    this.add(this.rings, now.set(pose.x, track.height(pose.x, pose.z) + 0.12, pose.z), MARK);
  }

  private drawBlast(ctx: RaceContext, m: Missile, seen: Seen) {
    const age = ctx.time - m.blastAt;
    if (age > SPOT_TIME) return;
    if (seen.blastAt !== m.blastAt) {
      seen.blastAt = m.blastAt;
      this.explode(m);
    }
    this.lieOn(ctx, m.x, m.z);
    const snow = ctx.track.height(m.x, m.z);
    this.size.setScalar(3 * Math.min(1, age * 10) * smoothstep(SPOT_TIME, SPOT_TIME * 0.6, age));
    this.add(this.spots, this.now.set(m.x, snow + 0.08, m.z));
    const t = age / RING_TIME;
    if (t >= 1) return;
    // To the edge of the danger at once, and a little beyond while it gets thin.
    this.size.setScalar(BLAST_RADIUS * (0.3 + 0.95 * (1 - (1 - t) ** 3)));
    this.add(this.rings, this.now.set(m.x, snow + 0.16, m.z), RING);
  }

  /** A flash, a ball of fire that turns to smoke, and snow all around. */
  private explode(m: Missile) {
    this.puff(m, 0, BLAST_RADIUS * 0.75, 0.13, FLASH);
    for (let i = 0; i < 26; i++) this.puff(m, 11, i % 3 ? 1.05 : 1.55, 0.65 + Math.random() * 0.4, FIRE);
    this.stage.effects.burst(m, this.still, 45, 8);
  }

  private puff(at: Readonly<THREE.Vector3Like>, speed: number, size: number, life: number, look: Tones) {
    const p = this.puffs[this.nextPuff];
    this.nextPuff = (this.nextPuff + 1) % PUFFS;
    // Evenly in all directions, but rather up than into the snow.
    const up = Math.random() * 1.6 - 0.6;
    const angle = Math.random() * Math.PI * 2;
    const flat = Math.sqrt(1 - Math.min(1, up * up));
    const fast = speed * (0.45 + Math.random() * 0.55);
    p.vx = Math.cos(angle) * flat * fast;
    p.vy = up * fast;
    p.vz = Math.sin(angle) * flat * fast;
    p.x = at.x;
    p.y = at.y;
    p.z = at.z;
    p.size = size * (0.75 + Math.random() * 0.5);
    p.age = 0;
    p.life = life * (0.85 + Math.random() * 0.3);
    p.tones = look;
  }

  private drawPuffs(dt: number) {
    this.turn.identity();
    const slower = Math.exp(-4 * dt);
    for (const p of this.puffs) {
      if (p.age >= p.life) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= slower;
      p.vy = p.vy * slower + 1.2 * dt;
      p.vz *= slower;
      const t = p.age / p.life;
      p.age += dt;
      // Swells up quickly, and shrinks away instead of getting transparent.
      let size = p.size * (0.45 + 0.75 * smoothstep(0, 0.3, t)) * (1 - smoothstep(0.45, 1, t));
      if (p.tones === this.look) size *= smoothstep(CLEAR[0], CLEAR[1], this.stage.camera.position.distanceTo(p));
      if (size < 0.02) continue;
      this.size.set(size, size * 0.92, size);
      this.add(this.smoke, p, toneAt(p.tones, t, this.color));
    }
  }

  /** Turns flat things so that they lie on the slope. */
  private lieOn(ctx: RaceContext, x: number, z: number) {
    ctx.track.normalAt(x, z, this.normal);
    this.turn.setFromUnitVectors(UP, this.normal);
  }
}

/** Fat and friendly, like out of a toy box. The nose points to -z, and the origin is in the middle. */
function missileGeometry() {
  const round = (points: [radius: number, along: number][], color: number) => (
    paint(new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), 16), color)
  );
  const parts = [
    round([[0.3, -0.98], [0.42, -0.7], [0.5, -0.25], [0.52, 0.15], [0.49, 0.48]], 0xfff6e8),
    // A yellow stripe that stands out a little, and a red nose.
    round([[0.49, 0.44], [0.535, 0.47], [0.525, 0.62], [0.47, 0.66]], 0xffc42b),
    round([[0.485, 0.6], [0.43, 0.85], [0.33, 1.08], [0.18, 1.26], [0, 1.33]], 0xff5638),
    // The nozzle, open at the back.
    round([[0.24, -0.9], [0.36, -1.22], [0.29, -1.22], [0.1, -0.98]], 0x22315c),
  ];
  const fin = new THREE.Shape([[0.34, -0.2], [0.98, -0.85], [1.02, -1.28], [0.78, -1.2], [0.3, -0.92]].map(([x, y]) => new THREE.Vector2(x, y)));
  for (let i = 0; i < 4; i++) {
    const shape = new THREE.ExtrudeGeometry(fin, { depth: 0.07, bevelSize: 0.035, bevelThickness: 0.035, bevelSegments: 1 });
    parts.push(paint(shape.translate(0, 0, -0.035).rotateY(Math.PI / 4 + (i * Math.PI) / 2), i % 2 ? 0xff5638 : 0xe23a5e));
  }
  // Grim eyes on both sides of the nose.
  for (const side of [-1, 1]) {
    const eye = (radius: number, out: number, color: number, along: number) => (
      paint(new THREE.SphereGeometry(radius, 10, 7).scale(1, 1, 0.45).translate(0, along, out).rotateY(side * 0.75), color)
    );
    parts.push(eye(0.17, 0.4, 0xffffff, 0.87), eye(0.085, 0.47, 0x22315c, 0.92));
  }
  return merge(parts).rotateX(-Math.PI / 2);
}

/** A round puff. Its light is painted on: sunny on top and blue below, but always bright, as fire has to be. */
function puffGeometry() {
  const puff = paint(new THREE.IcosahedronGeometry(1, 1), 0xffffff);
  const { position, color } = puff.attributes;
  const [low, high] = [new THREE.Color(0xc4bfe6), new THREE.Color(0xffffff)];
  const mixed = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    mixed.lerpColors(low, high, smoothstep(-0.8, 0.5, position.getY(i)));
    color.setXYZ(i, mixed.r, mixed.g, mixed.b);
  }
  return puff;
}

/** White-hot at the nozzle, then yellow and orange to a red tip. It grows backwards from the nozzle. */
function flameGeometry() {
  const heat = tones([0, 0xfffbe0], [0.22, 0xffe14d], [0.5, 0xff9a2e], [1, 0xff4a2e]);
  const length = 2;
  const flame = paint(new THREE.LatheGeometry([[0, 0], [0.27, 0.05], [0.37, 0.4], [0.31, 0.8], [0.18, 1.35], [0, length]]
    .map(([r, y]) => new THREE.Vector2(r, y)), 10), 0xffffff);
  const { position, color } = flame.attributes;
  const mixed = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    toneAt(heat, position.getY(i) / length, mixed);
    color.setXYZ(i, mixed.r, mixed.g, mixed.b);
  }
  return flame.rotateX(Math.PI / 2).translate(0, 0, 1.1);
}
