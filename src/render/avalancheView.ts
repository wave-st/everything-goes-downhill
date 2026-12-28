import * as THREE from 'three';
import type { AvalancheLane, AvalancheZone, RaceContext, RaceViewPart, Track } from '../contracts';
import { ballAt, isInLane, laneAt, makeBall } from '../sim/avalanche';
import { courseYaw } from '../sim/terrain';
import { FOG_FAR } from './atmosphere';
import { noise } from './noise';
import type { Stage } from './raceView';
import { disposeTree } from './resources';
import { canvasTexture, merge, paint } from './shapes';

/** Balls drawn at once: those of the next zone, and of one just behind it. */
const MOST = 64;
const BEHIND = 40;
/** Balls that break up further away than this do so without a cloud. */
const CLOUD_REACH = 110;
/** Metres between two pairs of signs. */
const SIGN_GAP = 50;
/** Points across the groove that a lane has worn into the snow. */
const GROOVE = [-1, -0.6, 0.6, 1];
const GROOVE_ROWS = 28;

interface ZoneView {
  zone: AvalancheZone;
  still: THREE.Group;
}

/** Warning signs, grooves in the snow and the rolling snowballs of all avalanche zones. */
export class AvalancheView implements RaceViewPart {
  private readonly root = new THREE.Group();
  private readonly zones: ZoneView[] = [];
  private readonly balls: THREE.InstancedMesh;
  private readonly shadows: THREE.InstancedMesh;
  private readonly rolling = new Map<AvalancheLane, boolean>();
  private track: Track | null = null;
  private time = 0;
  private lastTime = 0;

  private readonly ball = makeBall();
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly size = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly speed = { x: 0, y: 2, z: 0 };

  constructor(private readonly stage: Stage) {
    this.balls = new THREE.InstancedMesh(ballGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), MOST);
    this.shadows = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: softDisc(), color: 0x1d3f78, transparent: true, opacity: 0.6, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }), MOST);
    this.shadows.renderOrder = 2;
    for (const mesh of [this.balls, this.shadows]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
    }
    stage.scene.add(this.root);
  }

  start(ctx: RaceContext) {
    this.time = this.lastTime = ctx.time;
    this.rolling.clear();
    if (this.track === ctx.track) return;
    // Only once: a view belongs to one track.
    this.track = ctx.track;
    if (ctx.track.avalanches.length === 0) return;
    const pole = poleGeometry();
    const poleMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
    const face = faceGeometry();
    const faceMaterial = new THREE.MeshBasicMaterial({ map: signTexture(), alphaTest: 0.5, side: THREE.DoubleSide });
    const grooveMaterial = new THREE.MeshBasicMaterial({
      color: 0x2b5597, vertexColors: true, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    for (const zone of ctx.track.avalanches) {
      const still = new THREE.Group();
      const x = ctx.track.centerX(zone.from);
      still.position.set(x, ctx.track.baseHeight(x, -zone.from), -zone.from);
      const spots = signSpots(ctx.track, zone);
      const poles = new THREE.InstancedMesh(pole, poleMaterial, spots.length);
      const faces = new THREE.InstancedMesh(face, faceMaterial, spots.length);
      spots.forEach(({ d, u }, i) => {
        const sx = ctx.track.centerX(d) + u;
        this.matrix.makeRotationY(-courseYaw(ctx.track, d))
          .setPosition(sx - still.position.x, ctx.track.baseHeight(sx, -d) - still.position.y, -d - still.position.z);
        poles.setMatrixAt(i, this.matrix);
        faces.setMatrixAt(i, this.matrix);
      });
      const grooves = new THREE.Mesh(grooveGeometry(ctx.track, zone, still.position), grooveMaterial);
      grooves.renderOrder = 1;
      still.add(poles, faces, grooves);
      still.visible = false;
      this.root.add(still);
      this.zones.push({ zone, still });
    }
  }

  frame(ctx: RaceContext, dt: number) {
    if (this.zones.length === 0) return;
    // Ticks and frames do not fall together, so follow the race's clock smoothly. It stands still during a pause.
    if (ctx.time !== this.lastTime) {
      this.time += dt;
      const off = ctx.time - this.time;
      this.time += Math.abs(off) > 0.1 ? off : off * 0.1;
      this.lastTime = ctx.time;
    }
    const { ball, balls, shadows, at, turn, size, axis, matrix } = this;
    const { camera, effects } = this.stage;
    const d = -camera.position.z;
    let count = 0;
    for (let z = 0; z < this.zones.length; z++) {
      const { zone, still } = this.zones[z];
      still.visible = zone.from < d + FOG_FAR && zone.to > d - BEHIND;
      if (!still.visible) continue;
      if (count === 0) {
        balls.position.copy(still.position);
        shadows.position.copy(still.position);
      }
      for (let i = 0; i < zone.lanes.length; i++) {
        const lane = zone.lanes[i];
        for (let which = 0; which < lane.balls && count < MOST; which++) {
          const isRolling = ballAt(ctx.track, lane, this.time, ball, which);
          if (which === lane.balls - 1) {
            // The oldest one: once it is gone, it has broken up.
            if (!isRolling && this.rolling.get(lane)) this.breakUp(ctx.track, lane, d, effects);
            this.rolling.set(lane, isRolling);
          }
          if (!isRolling) continue;
          at.set(ball.x, ball.y, ball.z).sub(balls.position);
          axis.set(ball.vz, 0, -ball.vx).normalize();
          turn.setFromAxisAngle(axis, ball.rolled / lane.radius);
          balls.setMatrixAt(count, matrix.compose(at, turn, size.setScalar(ball.radius)));
          ctx.track.normalAt(ball.x, ball.z, axis as THREE.Vector3);
          at.y += 0.06 - ball.radius * 0.9;
          turn.setFromUnitVectors(UP, axis);
          shadows.setMatrixAt(count++, matrix.compose(at, turn, size.setScalar(ball.radius * 1.5)));
        }
      }
    }
    balls.count = shadows.count = count;
    balls.visible = shadows.visible = count > 0;
    balls.instanceMatrix.needsUpdate = shadows.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.root.removeFromParent();
    disposeTree(this.root);
  }

  private breakUp(track: Track, lane: AvalancheLane, cameraAt: number, effects: Stage['effects']) {
    const u = lane.side * (lane.start - lane.across);
    const d = laneAt(lane, u);
    if (Math.abs(d - cameraAt) > CLOUD_REACH) return;
    const { at, speed } = this;
    at.set(track.centerX(d) + u, 0, -d);
    at.y = track.height(at.x, at.z) + 0.8;
    speed.x = -lane.side * lane.speed * 0.5;
    effects.burst(at, speed, 16, 4);
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/** Pairs of signs at both edges: where the zone begins and ends, and between the lanes on the way. */
function signSpots(track: Track, zone: AvalancheZone) {
  const spots: { d: number; u: number }[] = [];
  const pairs = Math.max(1, Math.round((zone.to - zone.from) / SIGN_GAP));
  for (let i = 0; i <= pairs; i++) {
    const wanted = zone.from + ((zone.to - zone.from) * i) / pairs;
    for (const side of [-1, 1]) {
      // As near as possible, but not where a ball would run it over.
      for (let step = 0; step < 30; step++) {
        const d = wanted + (step % 2 ? 1 : -1) * Math.ceil(step / 2);
        const u = side * (track.halfWidth(d) + 0.8);
        if (d < zone.from || d > zone.to || isInLane([zone], d, u, 1)) continue;
        spots.push({ d, u });
        break;
      }
    }
  }
  return spots;
}

/** A darker strip that lies on the snow along every lane, fading at its sides and ends. */
function grooveGeometry(track: Track, zone: AvalancheZone, origin: THREE.Vector3) {
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const n = GROOVE.length;
  for (const lane of zone.lanes) {
    const first = positions.length / 3;
    for (let r = 0; r <= GROOVE_ROWS; r++) {
      const s = (r / GROOVE_ROWS) * lane.across;
      const u = lane.side * (lane.start - s);
      for (let c = 0; c < n; c++) {
        const d = laneAt(lane, u) + GROOVE[c] * lane.radius * 0.9;
        const x = track.centerX(d) + u;
        positions.push(x - origin.x, track.height(x, -d) + 0.05 - origin.y, -d - origin.z);
        const ends = Math.min(1, r / 5, (GROOVE_ROWS - r) / 3);
        colors.push(1, 1, 1, (c === 0 || c === n - 1 ? 0 : 0.34) * ends);
        if (r === 0 || c === 0) continue;
        const k = first + r * n + c;
        // Seen from above, whichever side the lane starts on.
        if (lane.side > 0) index.push(k, k - 1, k - n, k - 1, k - n - 1, k - n);
        else index.push(k, k - n, k - 1, k - 1, k - n, k - n - 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  g.setIndex(index);
  return g;
}

/** A lumpy snowball of radius 1 with blue hollows and a few stones, so that one can see it roll. */
export function ballGeometry() {
  const lump = new THREE.IcosahedronGeometry(1, 2);
  const p = lump.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const k = 0.92 + 0.16 * noise(x * 2.3 + 7, z * 2.3 + y * 1.9 + 3);
    p.setXYZ(i, x * k, y * k, z * k);
  }
  lump.computeVertexNormals();
  const snow = paint(lump, 0xffffff);
  const q = snow.getAttribute('position');
  const c = snow.getAttribute('color');
  const [light, dark, mixed] = [new THREE.Color(0xf4f9ff), new THREE.Color(0x86aee6), new THREE.Color()];
  for (let i = 0; i < q.count; i += 3) {
    // One tone for each facet.
    const patch = noise(q.getX(i) * 1.8 + 20, q.getZ(i) * 1.8 + q.getY(i) * 2.2 + 20);
    mixed.copy(light).lerp(dark, Math.min(1, Math.max(0, (patch - 0.42) * 4)) * 0.85);
    for (let k = 0; k < 3; k++) c.setXYZ(i + k, mixed.r, mixed.g, mixed.b);
  }
  const stones = [[0.6, 0.7, 0.3], [-0.8, 0.1, 0.55], [0.1, -0.75, -0.6], [-0.3, 0.5, -0.8]].map(([x, y, z]) => (
    paint(new THREE.IcosahedronGeometry(0.16, 0).translate(x * 0.98, y * 0.98, z * 0.98), 0x4b5170)
  ));
  return merge([snow, ...stones]);
}

const SIGN_HEIGHT = 3.1;

function poleGeometry() {
  // Striped like the poles beside mountain roads.
  const parts = Array.from({ length: 6 }, (_, i) => (
    paint(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6, 1, true).translate(0, 0.05 + i * 0.5, -0.06), i % 2 ? 0xfff6e8 : 0x22315c)
  ));
  return merge(parts);
}

const faceGeometry = () => new THREE.PlaneGeometry(2.9, 2.9).translate(0, SIGN_HEIGHT, 0.03);

/** The usual warning: a yellow diamond with snow tumbling down a slope. */
const signTexture = () => canvasTexture(128, 128, (ctx) => {
  const diamond = (r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(64, 64 - r);
    ctx.lineTo(64 + r, 64);
    ctx.lineTo(64, 64 + r);
    ctx.lineTo(64 - r, 64);
    ctx.fill();
  };
  diamond(63, '#22315c');
  diamond(56, '#ffc42b');
  ctx.fillStyle = '#22315c';
  ctx.beginPath();
  ctx.moveTo(34, 46);
  ctx.lineTo(82, 94);
  ctx.lineTo(64, 112);
  ctx.lineTo(16, 64);
  ctx.fill();
  for (const [x, y, r] of [[65, 51, 14], [88, 82, 7], [64, 25, 6], [94, 58, 5]]) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fill();
  }
});

export const softDisc = () => canvasTexture(64, 64, (ctx) => {
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.8)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
});
