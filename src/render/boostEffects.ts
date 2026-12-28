import * as THREE from 'three';
import type { RaceContext, RacerView, RaceViewPart, SkierPose } from '../contracts';
import { clamp, ease } from '../sim/math';
import type { Stage } from './raceView';

/** Cross-sections of a trail, and the metres between them. */
const SECTIONS = 16;
const SPACING = 0.75;
/** Two bands per racer, one behind each ski. */
const BAND_OFFSET = 0.24;
const BAND_WIDTH = 0.17;
/** Streaks rushing past every boosting racer, and more around the view of the local one. */
const STREAKS = 9;
const VIEW_STREAKS = 26;
/** Extra field of view while the local racer boosts (degrees). */
const WIDER = 9;
/** A racer further than this from their last place was moved there. */
const TELEPORT = 25;

/** Hot pink close to the skis, violet at the end. Not orange: that means "jump here" on the ground. */
const NEAR_COLOR = new THREE.Color('#ff2f86');
const FAR_COLOR = new THREE.Color('#7a3cff');
const STREAK_COLOR = new THREE.Color('#ffd34d');

const BAND_VERTICES = SECTIONS * 4;
const RACER_VERTICES = BAND_VERTICES + STREAKS * 4;

/**
 * Trails and speed streaks of every boosting racer, in one mesh and so one draw
 * call; none while nobody boosts. The local racer also gets a wider view.
 */
export class BoostEffects implements RaceViewPart {
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly position: THREE.BufferAttribute;
  private readonly color: THREE.BufferAttribute;
  /** How strongly each racer glows, 0..1. */
  private readonly glow: Float32Array;
  /** Where the newest finished section of each trail is. */
  private readonly lastX: Float32Array;
  private readonly lastY: Float32Array;
  private readonly lastZ: Float32Array;
  private readonly seeds = new Float32Array((STREAKS + VIEW_STREAKS) * 3);
  private clock = 0;

  constructor(private readonly stage: Stage) {
    const count = stage.characters.length;
    this.glow = new Float32Array(count);
    this.lastX = new Float32Array(count);
    this.lastY = new Float32Array(count);
    this.lastZ = new Float32Array(count);
    for (let i = 0; i < this.seeds.length; i++) this.seeds[i] = Math.random();

    const vertices = count * RACER_VERTICES + VIEW_STREAKS * 4;
    const geometry = new THREE.BufferGeometry();
    this.position = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3);
    this.position.setUsage(THREE.DynamicDrawUsage);
    this.color = new THREE.BufferAttribute(new Float32Array(vertices * 4), 4);
    this.color.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('color', this.color);
    const index: number[] = [];
    for (let id = 0; id < count; id++) {
      const from = id * RACER_VERTICES;
      for (let s = 0; s < SECTIONS; s++) {
        const share = s / (SECTIONS - 1);
        for (let v = 0; v < 4; v++) this.paint(from + s * 4 + v, NEAR_COLOR, FAR_COLOR, share);
        if (s === SECTIONS - 1) continue;
        const a = from + s * 4;
        for (const k of [a, a + 2]) index.push(k, k + 1, k + 4, k + 1, k + 5, k + 4);
      }
      for (let i = 0; i < STREAKS; i++) this.addStreak(index, from + BAND_VERTICES + i * 4);
    }
    for (let i = 0; i < VIEW_STREAKS; i++) this.addStreak(index, count * RACER_VERTICES + i * 4);
    geometry.setIndex(index);

    const material = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
    stage.scene.add(this.mesh);
  }

  start() {
    this.glow.fill(0);
    this.mesh.visible = false;
  }

  frame(ctx: RaceContext, dt: number) {
    this.clock += dt;
    let any = false;
    for (const r of ctx.racers) {
      const on = r.boostFor > 0 && !r.crashed;
      const before = this.glow[r.id];
      if (!on && before === 0) continue;
      any = true;
      const { x, y, z } = r.pose;
      const moved = Math.hypot(x - this.lastX[r.id], z - this.lastZ[r.id]);
      if (before === 0 || moved > TELEPORT) this.gather(ctx, r);
      let glow = before + ((on ? 1 : 0) - before) * ease(on ? 14 : 6, dt);
      if (!on && glow < 0.02) glow = 0;
      this.glow[r.id] = glow;
      this.updateTrail(ctx, r, x, y, z);
      this.updateStreaks(r, glow);
    }
    this.mesh.visible = any;
    if (!any) return;

    const glow = this.glow[ctx.localId];
    this.updateView(ctx.racers[ctx.localId], glow);
    this.position.needsUpdate = true;
    this.color.needsUpdate = true;
    if (glow === 0) return;
    // The chase camera sets its own field of view anew every frame.
    this.stage.camera.fov += WIDER * glow;
    this.stage.camera.updateProjectionMatrix();
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  /** Puts the whole trail in one place: where the racer is. */
  private gather(ctx: RaceContext, r: RacerView) {
    const { x, y, z } = r.pose;
    for (let s = 0; s < SECTIONS; s++) this.writeSection(ctx, r.id, s, r.pose, x, y, z);
    this.lastX[r.id] = x;
    this.lastY[r.id] = y;
    this.lastZ[r.id] = z;
  }

  /** Section 0 follows the racer. Every few metres it is left behind and the others move up. */
  private updateTrail(ctx: RaceContext, r: RacerView, x: number, y: number, z: number) {
    const { id, pose } = r;
    const positions = this.position.array as Float32Array;
    const from = id * RACER_VERTICES * 3;
    for (;;) {
      const dx = x - this.lastX[id];
      const dy = y - this.lastY[id];
      const dz = z - this.lastZ[id];
      const moved = Math.hypot(dx, dy, dz);
      if (moved < SPACING) break;
      // Several at once when frames take long, so that the trail keeps its length.
      const step = SPACING / moved;
      this.lastX[id] += dx * step;
      this.lastY[id] += dy * step;
      this.lastZ[id] += dz * step;
      positions.copyWithin(from + 12, from, from + (SECTIONS - 1) * 12);
      this.writeSection(ctx, id, 1, pose, this.lastX[id], this.lastY[id], this.lastZ[id]);
    }
    this.writeSection(ctx, id, 0, pose, x, y, z);

    const colors = this.color.array as Float32Array;
    for (let s = 0; s < SECTIONS; s++) {
      const left = 1 - s / (SECTIONS - 1);
      const alpha = this.glow[id] * 0.85 * left;
      for (let v = 0; v < 4; v++) colors[(id * RACER_VERTICES + s * 4 + v) * 4 + 3] = alpha;
    }
  }

  private writeSection(
    ctx: RaceContext, id: number, section: number, pose: Readonly<SkierPose>, x: number, y: number, z: number,
  ) {
    const positions = this.position.array as Float32Array;
    // Across the direction of travel, so that a spin does not twist the bands.
    const { vel } = ctx.racers[id];
    const speed = Math.hypot(vel.x, vel.z);
    const cos = speed > 1 ? -vel.z / speed : Math.cos(pose.yaw);
    const sin = speed > 1 ? vel.x / speed : Math.sin(pose.yaw);
    for (let v = 0; v < 4; v++) {
      const across = (v < 2 ? -BAND_OFFSET : BAND_OFFSET) + (v % 2 ? BAND_WIDTH : -BAND_WIDTH);
      const k = (id * RACER_VERTICES + section * 4 + v) * 3;
      positions[k] = x + cos * across;
      positions[k + 2] = z + sin * across;
      positions[k + 1] = Math.max(y, ctx.track.height(positions[k], positions[k + 2])) + 0.09;
    }
  }

  /** Streaks around the body, sliding backwards. */
  private updateStreaks(r: RacerView, glow: number) {
    const { pose, vel, id } = r;
    const speed = Math.hypot(vel.x, vel.y, vel.z) || 1;
    const camera = this.stage.camera.position;
    for (let i = 0; i < STREAKS; i++) {
      const angle = (i + this.seeds[i * 3]) * ((Math.PI * 2) / STREAKS);
      const slide = (this.clock * (1.6 + this.seeds[i * 3 + 1]) + this.seeds[i * 3 + 2]) % 1;
      const wide = 0.75 + this.seeds[i * 3 + 1] * 0.55;
      const along = (1.2 - slide * 5.5) / speed;
      const side = Math.cos(angle) * wide;
      const flat = Math.hypot(vel.x, vel.z) || 1;
      this.writeStreak(
        id * RACER_VERTICES + BAND_VERTICES + i * 4,
        pose.x + vel.x * along - (vel.z / flat) * side,
        pose.y + vel.y * along + 1.05 + Math.sin(angle) * wide * 0.8,
        pose.z + vel.z * along + (vel.x / flat) * side,
        vel, 1.5 / speed, 0.03, camera, glow * Math.sin(slide * Math.PI) * 0.9,
      );
    }
  }

  /** Streaks around the edge of the view, rushing towards the camera. The middle stays clear. */
  private updateView(r: RacerView, glow: number) {
    const camera = this.stage.camera;
    const m = camera.matrix.elements;
    camera.updateMatrix();
    const tall = Math.tan((camera.fov * Math.PI) / 360);
    const { vel } = r;
    const speed = Math.hypot(vel.x, vel.y, vel.z) || 1;
    const from = this.stage.characters.length * RACER_VERTICES;
    for (let i = 0; i < VIEW_STREAKS; i++) {
      const k = (STREAKS + i) * 3;
      const angle = (i + this.seeds[k]) * ((Math.PI * 2) / VIEW_STREAKS);
      const slide = (this.clock * (1.3 + this.seeds[k + 1]) + this.seeds[k + 2]) % 1;
      const depth = 15 - slide * 11;
      const out = (0.86 + this.seeds[k + 2] * 0.3) * 9 * tall;
      const x = Math.cos(angle) * out * clamp(camera.aspect, 0.55, 2.2);
      const y = Math.sin(angle) * out;
      this.writeStreak(
        from + i * 4,
        camera.position.x + m[0] * x + m[4] * y - m[8] * depth,
        camera.position.y + m[1] * x + m[5] * y - m[9] * depth,
        camera.position.z + m[2] * x + m[6] * y - m[10] * depth,
        vel, 2.2 / speed, 0.035, camera.position, glow * Math.sin(slide * Math.PI) * 0.75,
      );
    }
  }

  /** A thin diamond along `dir`, turned towards the camera. */
  private writeStreak(
    vertex: number, x: number, y: number, z: number, dir: Readonly<THREE.Vector3Like>, length: number, width: number,
    camera: THREE.Vector3, alpha: number,
  ) {
    const a = this.position.array as Float32Array;
    const cx = x - camera.x;
    const cy = y - camera.y;
    const cz = z - camera.z;
    let sx = dir.y * cz - dir.z * cy;
    let sy = dir.z * cx - dir.x * cz;
    let sz = dir.x * cy - dir.y * cx;
    const w = width / (Math.hypot(sx, sy, sz) || 1);
    sx *= w;
    sy *= w;
    sz *= w;
    const k = vertex * 3;
    a[k] = x + dir.x * length * 0.3;
    a[k + 1] = y + dir.y * length * 0.3;
    a[k + 2] = z + dir.z * length * 0.3;
    a[k + 3] = x + sx;
    a[k + 4] = y + sy;
    a[k + 5] = z + sz;
    a[k + 6] = x - sx;
    a[k + 7] = y - sy;
    a[k + 8] = z - sz;
    a[k + 9] = x - dir.x * length * 0.7;
    a[k + 10] = y - dir.y * length * 0.7;
    a[k + 11] = z - dir.z * length * 0.7;
    const colors = this.color.array as Float32Array;
    for (let v = 0; v < 4; v++) colors[(vertex + v) * 4 + 3] = alpha;
  }

  private addStreak(index: number[], vertex: number) {
    index.push(vertex, vertex + 1, vertex + 2, vertex + 1, vertex + 3, vertex + 2);
    for (let v = 0; v < 4; v++) this.paint(vertex + v, STREAK_COLOR, STREAK_COLOR, 0);
  }

  /** Starts invisible: the opacity is written while boosting. */
  private paint(vertex: number, from: THREE.Color, to: THREE.Color, share: number) {
    const mix = (key: 'r' | 'g' | 'b') => from[key] + (to[key] - from[key]) * share;
    this.color.setXYZW(vertex, mix('r'), mix('g'), mix('b'), 0);
  }
}
