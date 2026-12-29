import * as THREE from 'three';
import type { RaceContext, RaceViewPart } from '../contracts';
import { makeBall } from '../sim/avalanche';
import { Items, MOST_BANANAS, MOST_SNOWBALLS, SNOWBALL_RANGE, SNOWBALL_SPEED, snowballAt } from '../sim/items';
import { BLAST_RADIUS, MOST_MISSILES } from '../sim/missile';
import { FOG_FAR } from './atmosphere';
import { ballGeometry, softDisc } from './avalancheView';
import type { Stage } from './raceView';
import { disposeTree } from './resources';
import { canvasTexture, merge, paint } from './shapes';

/** Boxes drawn at once: several rows of five. */
const BOXES = 40;
const BEHIND = 30;
/** Clouds further away than this are not worth it. */
const CLOUD_REACH = 110;
/** Seconds between two puffs of snow behind a rolling snowball. */
const PUFF_EVERY = 0.08;
/** Seconds an explosion lasts. */
const BLAST_TIME = 0.55;
const HOT = new THREE.Color(0xfff2a0);
const COOL = new THREE.Color(0xff4a1c);
/** The shield flickers for this long before it is gone. */
const FLICKER = 1;
/** Seconds after its start when a snowball is as good as gone. */
const LAST_SEEN = SNOWBALL_RANGE / SNOWBALL_SPEED - 0.05;
const STEP = 256;
const UP = new THREE.Vector3(0, 1, 0);

/** Item boxes, bananas, thrown snowballs, missiles with their explosions, and shields. One draw call for each kind. */
export class ItemView implements RaceViewPart {
  private readonly root = new THREE.Group();
  private readonly boxes: THREE.InstancedMesh;
  private readonly bananas: THREE.InstancedMesh;
  private readonly balls: THREE.InstancedMesh;
  private readonly missiles: THREE.InstancedMesh;
  private readonly blasts: THREE.InstancedMesh;
  private readonly shadows: THREE.InstancedMesh;
  private readonly shields: THREE.InstancedMesh;
  private readonly meshes: THREE.InstancedMesh[];

  private items: Items | null = null;
  private time = 0;
  private lastTime = 0;
  private puffIn = 0;
  private puffs = false;
  private boxThere: boolean[] = [];
  private ballThere: boolean[] = [];
  /** Race time of the last explosion shown, for every missile. */
  private blastSeen: number[] = [];

  private readonly ball = makeBall();
  private readonly spot = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly size = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly color = new THREE.Color();
  private readonly matrix = new THREE.Matrix4();
  private readonly speed = { x: 0, y: 2, z: 0 };

  constructor(private readonly stage: Stage) {
    const racers = stage.characters.length;
    const make = (geometry: THREE.BufferGeometry, material: THREE.Material, most: number) => {
      const mesh = new THREE.InstancedMesh(geometry, material, most);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      return mesh;
    };
    this.boxes = make(new THREE.BoxGeometry(1.5, 1.5, 1.5), new THREE.MeshBasicMaterial({ map: boxTexture() }), BOXES);
    this.bananas = make(bananaGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), racers * MOST_BANANAS);
    this.balls = make(ballGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), racers * MOST_SNOWBALLS);
    this.missiles = make(missileGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), racers * MOST_MISSILES);
    this.blasts = make(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.8, depthWrite: false,
    }), racers * MOST_MISSILES);
    this.blasts.renderOrder = 4;
    for (let i = 0; i < racers * MOST_MISSILES; i++) this.blasts.setColorAt(i, HOT);
    this.shadows = make(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: softDisc(), color: 0x1d3f78, transparent: true, opacity: 0.6, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }), racers * (MOST_SNOWBALLS + MOST_BANANAS + MOST_MISSILES));
    this.shadows.renderOrder = 2;
    this.shields = make(new THREE.IcosahedronGeometry(1.45, 2), new THREE.MeshBasicMaterial({
      color: 0x35d6ff, transparent: true, opacity: 0.36, depthWrite: false,
    }), racers);
    this.shields.renderOrder = 4;
    this.meshes = [this.boxes, this.bananas, this.balls, this.missiles, this.blasts, this.shadows, this.shields];
    stage.scene.add(this.root);
  }

  start(ctx: RaceContext) {
    this.items = ctx.items.length > 0 ? ctx.system(Items) : null;
    this.root.visible = this.items !== null;
    this.time = this.lastTime = ctx.time;
    this.boxThere = ctx.track.itemBoxes.map(() => true);
    this.ballThere = this.items?.snowballs.map(() => false) ?? [];
    this.blastSeen = this.items?.missiles.map(() => -Infinity) ?? [];
    ctx.events.on((e) => {
      // Snowballs fall apart by themselves, below.
      if (e.type !== 'itemGone' || e.item === 'snowball' || !this.items) return;
      const { x, y, z } = ctx.racers[e.racer].pose;
      this.cloud(x, y + 0.5, z, 6, 2);
    });
  }

  frame(ctx: RaceContext, dt: number) {
    const { items } = this;
    if (!items) return;
    // As for avalanches: follow the race's clock smoothly, and stand still in a pause.
    if (ctx.time !== this.lastTime) {
      this.time += dt;
      const off = ctx.time - this.time;
      this.time += Math.abs(off) > 0.1 ? off : off * 0.1;
      this.lastTime = ctx.time;
    }
    // Small numbers for the graphics chip.
    const { x, y, z } = this.stage.camera.position;
    this.root.position.set(x, y, z).divideScalar(STEP).round().multiplyScalar(STEP);
    for (const mesh of this.meshes) mesh.count = 0;
    this.puffIn -= dt;
    this.puffs = this.puffIn <= 0;
    if (this.puffs) this.puffIn = PUFF_EVERY;
    this.drawBoxes(ctx, items, -z);
    this.drawBananas(items, -z);
    this.drawBalls(ctx, items);
    this.drawMissiles(ctx, items);
    this.drawShields(ctx);
    for (const mesh of this.meshes) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.root.removeFromParent();
    disposeTree(this.root);
  }

  private add(mesh: THREE.InstancedMesh, x: number, y: number, z: number, size: number) {
    this.at.set(x, y, z).sub(this.root.position);
    mesh.setMatrixAt(mesh.count++, this.matrix.compose(this.at, this.turn, this.size.setScalar(size)));
  }

  private drawBoxes(ctx: RaceContext, items: Items, d: number) {
    const { itemBoxes } = ctx.track;
    this.turn.setFromAxisAngle(UP, this.time * 1.6);
    for (let i = 0; i < itemBoxes.length && this.boxes.count < BOXES; i++) {
      const { x, z } = itemBoxes[i];
      if (-z < d - BEHIND) continue;
      if (-z > d + FOG_FAR) break;
      const since = ctx.time - items.boxFrom[i];
      const isThere = since >= 0;
      const y = ctx.track.height(x, z) + 1.35 + Math.sin(this.time * 2.5 + i) * 0.15;
      if (!isThere && this.boxThere[i]) this.cloud(x, y, z, 8, 3);
      this.boxThere[i] = isThere;
      if (isThere) this.add(this.boxes, x, y, z, Math.min(1, 0.2 + since * 3));
    }
  }

  private drawBananas(items: Items, d: number) {
    for (let i = 0; i < items.bananas.length; i++) {
      const b = items.bananas[i];
      if (!b.live || -b.z < d - BEHIND || -b.z > d + FOG_FAR) continue;
      this.turn.setFromAxisAngle(UP, Math.sin(b.id * 2.4 + i) * 0.7);
      this.add(this.bananas, b.x, b.y + 0.12, b.z, 1);
      this.turn.identity();
      this.add(this.shadows, b.x, b.y + 0.05, b.z, 0.9);
    }
  }

  private drawBalls(ctx: RaceContext, items: Items) {
    const { ball, axis, turn } = this;
    const puffs = this.puffs;
    for (let i = 0; i < items.snowballs.length; i++) {
      const s = items.snowballs[i];
      const wasThere = this.ballThere[i];
      // Another player's clock may be a little ahead: then it waits at its start.
      const isThere = s.live && snowballAt(ctx.track, s, Math.max(this.time, s.at), ball);
      this.ballThere[i] = isThere;
      if (!isThere) {
        // Its last place follows from its start.
        if (wasThere && snowballAt(ctx.track, s, Math.min(this.time - 0.05, s.at + LAST_SEEN), ball)) this.cloud(ball.x, ball.y, ball.z, 18, 5);
        continue;
      }
      const { x, y, z, radius } = ball;
      axis.set(ball.vz, 0, -ball.vx).normalize();
      turn.setFromAxisAngle(axis, ball.rolled / 1.8);
      this.add(this.balls, x, y, z, radius);
      if (puffs) this.cloud(x, y - radius * 0.7, z + radius * 0.6, 1, 0.8 + radius * 0.6);
      ctx.track.normalAt(x, z, axis as THREE.Vector3);
      turn.setFromUnitVectors(UP, axis);
      this.add(this.shadows, x, y + 0.06 - radius * 0.9, z, radius * 1.5);
    }
  }

  private drawMissiles(ctx: RaceContext, items: Items) {
    const { track } = ctx;
    // Between two ticks, like everything else that moves.
    const late = THREE.MathUtils.clamp(this.time - ctx.time, -0.02, 0.02);
    for (let i = 0; i < items.missiles.length; i++) {
      const m = items.missiles[i];
      if (m.live) {
        const d = m.d + m.speed * late;
        const x = track.centerX(d) + m.u;
        this.turn.setFromAxisAngle(UP, -Math.atan(track.centerX(d + 1) - track.centerX(d)));
        this.add(this.missiles, x, m.y, -d, 1);
        if (this.puffs) this.cloud(x, m.y, 1.5 - d, 1, 0.8);
        this.turn.identity();
        this.add(this.shadows, x, m.y - m.up + 0.08, -d, 0.9);
        continue;
      }
      const age = ctx.time - m.blastAt;
      if (age > BLAST_TIME) continue;
      if (this.blastSeen[i] !== m.blastAt) {
        this.blastSeen[i] = m.blastAt;
        this.cloud(m.x, m.y, m.z, 40, 7);
      }
      const t = age / BLAST_TIME;
      // Up at once to its full reach, and then it falls together.
      const size = BLAST_RADIUS * Math.min(1, 0.3 + t * 5) * Math.sqrt(1 - t);
      this.blasts.setColorAt(this.blasts.count, this.color.lerpColors(HOT, COOL, Math.min(1, t * 1.6)));
      this.blasts.instanceColor!.needsUpdate = true;
      this.add(this.blasts, m.x, m.y, m.z, size);
    }
  }

  private drawShields(ctx: RaceContext) {
    this.turn.setFromAxisAngle(UP, this.time * 2);
    for (const racer of ctx.racers) {
      const { shieldFor, pose } = racer;
      if (shieldFor <= 0 || racer.crashed || (shieldFor < FLICKER && (shieldFor * 7) % 1 > 0.6)) continue;
      this.add(this.shields, pose.x, pose.y + 0.95, pose.z, 1 + Math.sin(this.time * 9) * 0.03);
    }
  }

  private cloud(x: number, y: number, z: number, count: number, spread: number) {
    this.spot.set(x, y, z);
    if (this.stage.camera.position.distanceTo(this.spot) < CLOUD_REACH) this.stage.effects.burst(this.spot, this.speed, count, spread);
  }
}

/** Sunny yellow with a navy frame and question mark. */
const boxTexture = () => canvasTexture(128, 128, (ctx) => {
  ctx.fillStyle = '#22315c';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#ffc42b';
  ctx.fillRect(11, 11, 106, 106);
  ctx.fillStyle = '#22315c';
  ctx.font = '900 96px ui-rounded, system-ui, Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('?', 64, 70);
});

/** Fat and red, like in a cartoon. The nose points downhill. */
function missileGeometry() {
  const parts = [
    paint(new THREE.CylinderGeometry(0.34, 0.34, 1.5, 10), 0xff5638),
    paint(new THREE.CylinderGeometry(0.36, 0.36, 0.22, 10).translate(0, 0.35, 0), 0xfff6e8),
    paint(new THREE.ConeGeometry(0.34, 0.7, 10).translate(0, 1.1, 0), 0xfff6e8),
    paint(new THREE.ConeGeometry(0.28, 1.1, 8).rotateX(Math.PI).translate(0, -1.3, 0), 0xffc42b),
  ];
  for (const turn of [0, Math.PI / 2]) parts.push(paint(new THREE.BoxGeometry(1.4, 0.45, 0.08).translate(0, -0.6, 0).rotateY(turn), 0x22315c));
  return merge(parts).rotateX(-Math.PI / 2);
}

/** Bigger than life, leaning back, so that riders behind see its shape. */
function bananaGeometry() {
  const arc = 2.3;
  const parts = [paint(new THREE.TorusGeometry(0.62, 0.2, 6, 9, arc), 0xffd21f)];
  for (const end of [0, arc]) {
    parts.push(paint(new THREE.IcosahedronGeometry(0.17, 0).translate(Math.cos(end) * 0.62, Math.sin(end) * 0.62, 0), 0x5b3a1e));
  }
  // The middle of the arc points down.
  return merge(parts).rotateZ(-Math.PI / 2 - arc / 2).scale(1.35, 1.35, 1.35).rotateX(-0.9).translate(0, 0.75, 0);
}
