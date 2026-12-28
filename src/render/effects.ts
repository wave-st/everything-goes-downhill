import * as THREE from 'three';
import { clamp } from '../sim/math';
import type { SkierPose, SkierSim } from '../sim/skier';
import type { Track, Vec3 } from '../contracts';
import { canvasTexture } from './shapes';

const PARTICLES = 320;
const TRAIL_POINTS = 150;
const TRAIL_STEP = 0.7;
const FLAKES = 80;
const FLAKE_BOX = { x: 44, y: 24, z: 60 };
const UP = new THREE.Vector3(0, 1, 0);

/** Snow spray, ski tracks, the shadow blob and speed streaks. All buffers are reused. */
export class Effects {
  private readonly points: THREE.BufferAttribute;
  private readonly speeds = new Float32Array(PARTICLES * 3);
  private readonly life = new Float32Array(PARTICLES);
  private nextParticle = 0;
  private owed = 0;

  private readonly trail: THREE.BufferAttribute;
  private trailHead = 0;
  private trailX = 0;
  private trailZ = 0;
  private trailOn = false;

  private readonly shadow: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly flakes: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly flakeSpots = new Float32Array(FLAKES * 3);

  private readonly normal: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly normalVector = new THREE.Vector3();
  private landings = 0;
  private bumps = 0;

  constructor(scene: THREE.Scene, private readonly track: Track) {
    const dot = canvasTexture(64, 64, (ctx) => {
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.55, 'rgba(255,255,255,0.9)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
    });

    const spray = new THREE.BufferGeometry();
    this.points = new THREE.BufferAttribute(new Float32Array(PARTICLES * 3).fill(-1e5), 3);
    this.points.setUsage(THREE.DynamicDrawUsage);
    spray.setAttribute('position', this.points);
    const sprayMesh = new THREE.Points(
      spray,
      new THREE.PointsMaterial({ map: dot, size: 0.4, color: 0xd6e8ff, transparent: true, depthWrite: false }),
    );
    sprayMesh.frustumCulled = false;
    sprayMesh.renderOrder = 3;

    // Two ribbons, one per ski: four vertices for every trail point.
    const trail = new THREE.BufferGeometry();
    this.trail = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 12), 3);
    this.trail.setUsage(THREE.DynamicDrawUsage);
    trail.setAttribute('position', this.trail);
    const index: number[] = [];
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const a = i * 4;
      const b = ((i + 1) % TRAIL_POINTS) * 4;
      for (const k of [0, 2]) index.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
    }
    trail.setIndex(index);
    const trailMesh = new THREE.Mesh(
      trail,
      new THREE.MeshBasicMaterial({
        color: 0x8fb6e6, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }),
    );
    trailMesh.frustumCulled = false;
    trailMesh.renderOrder = 1;

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.4, 2.4).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        map: dot, color: 0x14305c, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      }),
    );
    this.shadow.renderOrder = 2;

    const streaks = new THREE.BufferGeometry();
    streaks.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FLAKES * 6), 3));
    this.flakes = new THREE.LineSegments(
      streaks,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }),
    );
    this.flakes.frustumCulled = false;
    this.flakes.renderOrder = 4;
    for (let i = 0; i < FLAKES; i++) {
      this.flakeSpots[i * 3] = Math.random() * FLAKE_BOX.x;
      this.flakeSpots[i * 3 + 1] = Math.random() * FLAKE_BOX.y;
      this.flakeSpots[i * 3 + 2] = Math.random() * FLAKE_BOX.z;
    }

    scene.add(sprayMesh, trailMesh, this.shadow, this.flakes);
  }

  reset(sim: SkierSim) {
    this.landings = sim.landings;
    this.bumps = sim.bumps;
    this.life.fill(0);
    (this.points.array as Float32Array).fill(-1e5);
    this.points.needsUpdate = true;
    (this.trail.array as Float32Array).fill(0);
    this.trail.needsUpdate = true;
    this.trailOn = false;
  }

  update(pose: SkierPose, sim: SkierSim, camera: THREE.Camera, dt: number) {
    this.updateSpray(pose, sim, dt);
    this.updateTrail(pose, sim);
    this.updateShadow(pose);
    this.updateFlakes(sim, camera);
  }

  private updateSpray(pose: SkierPose, sim: SkierSim, dt: number) {
    if (sim.landings !== this.landings) {
      this.landings = sim.landings;
      const count = clamp((sim.lastImpact - 3) * 3.5, 0, 42);
      for (let i = 0; i < count; i++) this.emit(pose, sim, 0.35, 2.5 + sim.lastImpact * 0.3, (i % 2 ? 1 : -1) * 3.5);
    }
    if (sim.bumps !== this.bumps) {
      this.bumps = sim.bumps;
      for (let i = 0; i < 45; i++) this.emit(pose, sim, 0.3, 5, 0);
    }
    if (sim.grounded) {
      const slide = Math.abs(Math.sin(sim.slip));
      this.owed += Math.min(sim.speed, 45) * (0.4 + slide * 14) * dt;
      while (this.owed >= 1) {
        this.owed--;
        // Carving throws snow to the outside of the turn.
        this.emit(pose, sim, 0.45, 1 + slide * 5, Math.sin(sim.slip) * 9);
      }
    }

    const position = this.points.array as Float32Array;
    for (let i = 0; i < PARTICLES; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      if (this.life[i] <= 0) {
        position[k + 1] = -1e5;
        continue;
      }
      this.speeds[k + 1] -= 13 * dt;
      position[k] += this.speeds[k] * dt;
      position[k + 1] += this.speeds[k + 1] * dt;
      position[k + 2] += this.speeds[k + 2] * dt;
    }
    this.points.needsUpdate = true;
  }

  private emit(pose: SkierPose, sim: SkierSim, follow: number, burst: number, sideways: number) {
    const i = this.nextParticle;
    this.nextParticle = (i + 1) % PARTICLES;
    const k = i * 3;
    const position = this.points.array as Float32Array;
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    const back = Math.random() * 0.9;
    const off = (Math.random() - 0.5) * 0.7;
    position[k] = pose.x + cos * off - sin * back;
    position[k + 1] = pose.y + 0.1;
    position[k + 2] = pose.z + sin * off + cos * back;
    this.speeds[k] = sim.vel.x * follow + (Math.random() - 0.5) * burst * 1.6 + cos * sideways;
    this.speeds[k + 1] = sim.vel.y * follow + (0.4 + Math.random()) * burst;
    this.speeds[k + 2] = sim.vel.z * follow + (Math.random() - 0.5) * burst * 1.6 + sin * sideways;
    this.life[i] = 0.35 + Math.random() * 0.4;
  }

  /**
   * The trail is a ring of cross-sections. Zero-width sections at take-off,
   * touchdown and the ring's end make the pieces between them invisible.
   */
  private updateTrail(pose: SkierPose, sim: SkierSim) {
    if (sim.grounded !== this.trailOn) {
      this.advanceTrail();
      this.writeTrail(pose, 0);
      this.trailOn = sim.grounded;
      if (sim.grounded) this.advanceTrail();
      this.trailX = pose.x;
      this.trailZ = pose.z;
    }
    if (!sim.grounded) return;
    this.writeTrail(pose, 1);
    const moved = Math.hypot(pose.x - this.trailX, pose.z - this.trailZ);
    if (moved < TRAIL_STEP) return;
    this.trailX = pose.x;
    this.trailZ = pose.z;
    this.advanceTrail();
    this.writeTrail(pose, 1);
  }

  private advanceTrail() {
    this.trailHead = (this.trailHead + 1) % TRAIL_POINTS;
    // The oldest section shrinks to a point: together with the one before it,
    // which follows the skier, this hides the seam of the ring.
    const oldest = ((this.trailHead + 2) % TRAIL_POINTS) * 12;
    const a = this.trail.array as Float32Array;
    for (let v = 3; v < 12; v++) a[oldest + v] = a[oldest + (v % 3)];
  }

  private writeTrail(pose: SkierPose, width: number) {
    this.writeSection(this.trailHead, pose, width);
    this.writeSection((this.trailHead + 1) % TRAIL_POINTS, pose, 0);
    this.trail.needsUpdate = true;
  }

  private writeSection(point: number, pose: SkierPose, width: number) {
    const a = this.trail.array as Float32Array;
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    for (let v = 0; v < 4; v++) {
      const across = ((v < 2 ? -0.22 : 0.22) + (v % 2 ? 0.09 : -0.09)) * width;
      const x = pose.x + cos * across;
      const z = pose.z + sin * across;
      const k = point * 12 + v * 3;
      a[k] = x;
      a[k + 1] = this.track.height(x, z) + 0.05;
      a[k + 2] = z;
    }
  }

  private updateShadow(pose: SkierPose) {
    const ground = this.track.height(pose.x, pose.z);
    const n = this.track.normalAt(pose.x, pose.z, this.normal);
    const up = clamp((pose.y - ground) / 9, 0, 1);
    this.shadow.position.set(pose.x + n.x * 0.08, ground + n.y * 0.08, pose.z + n.z * 0.08);
    this.shadow.quaternion.setFromUnitVectors(UP, this.normalVector.set(n.x, n.y, n.z));
    this.shadow.scale.setScalar(1 + up * 0.9);
    this.shadow.material.opacity = 0.62 - up * 0.2;
  }

  /** Snowflakes hang in the air around the camera and stretch into streaks with speed. */
  private updateFlakes(sim: SkierSim, camera: THREE.Camera) {
    const position = this.flakes.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = position.array as Float32Array;
    const wrap = (v: number, size: number) => v - Math.floor(v / size) * size - size / 2;
    const stretch = 0.012 + Math.max(0, sim.speed - 20) * 0.0011;
    for (let i = 0; i < FLAKES; i++) {
      const x = camera.position.x + wrap(this.flakeSpots[i * 3] - camera.position.x, FLAKE_BOX.x);
      const y = camera.position.y + wrap(this.flakeSpots[i * 3 + 1] - camera.position.y, FLAKE_BOX.y);
      const z = camera.position.z + wrap(this.flakeSpots[i * 3 + 2] - camera.position.z, FLAKE_BOX.z);
      const k = i * 6;
      a[k] = x;
      a[k + 1] = y;
      a[k + 2] = z;
      a[k + 3] = x - sim.vel.x * stretch;
      a[k + 4] = y - sim.vel.y * stretch;
      a[k + 5] = z - sim.vel.z * stretch;
    }
    position.needsUpdate = true;
    this.flakes.material.opacity = clamp(0.25 + (sim.speed - 15) / 45, 0.25, 0.85);
  }
}
