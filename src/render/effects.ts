import * as THREE from 'three';
import { clamp, smoothstep } from '../sim/math';
import type { SkierPose, SkierSim } from '../sim/skier';
import type { Track, Vec3 } from '../contracts';
import { canvasTexture } from './shapes';

const PARTICLES = 320;
const TRAIL_POINTS = 150;
const TRAIL_STEP = 0.7;
const FLAKES = 80;
const FLAKE_BOX = { x: 44, y: 24, z: 60 };

/** Snow spray, ski tracks and speed streaks for the racer in view. All buffers are reused. */
export class Effects {
  private readonly points: THREE.BufferAttribute;
  /** Size and opacity of every particle. */
  private readonly looks: THREE.BufferAttribute;
  private readonly fullLife = new Float32Array(PARTICLES);
  private readonly sizes = new Float32Array(PARTICLES);
  private readonly speeds = new Float32Array(PARTICLES * 3);
  private readonly life = new Float32Array(PARTICLES);
  private nextParticle = 0;
  private owed = 0;

  private readonly trail: THREE.BufferAttribute;
  private trailHead = 0;
  private trailX = 0;
  private trailZ = 0;
  private trailOn = false;
  private readonly trailAge = { value: 0 };

  private readonly flakes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly flakeSpots = new Float32Array(FLAKES * 3);

  private landings = 0;
  private bumps = 0;

  constructor(scene: THREE.Scene, private readonly track: Track, snow: THREE.ColorRepresentation = 0xffffff) {
    // A puff of snow: sunlit on top, blue underneath, so that it shows against white.
    const puff = canvasTexture(64, 64, (ctx) => {
      const tone = ctx.createLinearGradient(0, 8, 0, 58);
      tone.addColorStop(0, '#ffffff');
      tone.addColorStop(0.45, '#eaf3ff');
      tone.addColorStop(1, '#a9c8f4');
      ctx.fillStyle = tone;
      ctx.fillRect(0, 0, 64, 64);
      // Cut to a soft round shape.
      const shape = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      shape.addColorStop(0, 'rgba(0,0,0,1)');
      shape.addColorStop(0.5, 'rgba(0,0,0,0.8)');
      shape.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = shape;
      ctx.fillRect(0, 0, 64, 64);
    });
    const spray = new THREE.BufferGeometry();
    this.points = new THREE.BufferAttribute(new Float32Array(PARTICLES * 3).fill(-1e5), 3);
    this.points.setUsage(THREE.DynamicDrawUsage);
    this.looks = new THREE.BufferAttribute(new Float32Array(PARTICLES * 2), 2);
    this.looks.setUsage(THREE.DynamicDrawUsage);
    spray.setAttribute('position', this.points);
    spray.setAttribute('look', this.looks);
    const sprayMaterial = new THREE.PointsMaterial({ map: puff, color: snow, size: 1, transparent: true, depthWrite: false });
    sprayMaterial.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'attribute vec2 look;\nvarying float vAlpha;\nvoid main() {\n  vAlpha = look.y;')
        // Limited on screen, so that a puff right in front of the camera stays cheap.
        .replace('#include <fog_vertex>', '#include <fog_vertex>\n  gl_PointSize = min(gl_PointSize * look.x, 160.0);');
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'varying float vAlpha;\nvoid main() {')
        .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.a *= vAlpha;');
    };
    const sprayMesh = new THREE.Points(spray, sprayMaterial);
    sprayMesh.frustumCulled = false;
    sprayMesh.renderOrder = 3;

    // Two ribbons, one per ski: four vertices for every trail point. Across: a pushed-up rim, the groove, a rim.
    const groove = canvasTexture(64, 4, (ctx) => {
      const g = ctx.createLinearGradient(0, 0, 64, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.14, 'rgba(255,255,255,0.75)');
      g.addColorStop(0.24, 'rgba(134,174,230,0.55)');
      g.addColorStop(0.5, 'rgba(150,188,238,0.5)');
      g.addColorStop(0.74, 'rgba(178,208,246,0.45)');
      g.addColorStop(0.86, 'rgba(255,255,255,0.75)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 4);
    });
    groove.anisotropy = 4;
    const trail = new THREE.BufferGeometry();
    this.trail = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 12), 3);
    this.trail.setUsage(THREE.DynamicDrawUsage);
    trail.setAttribute('position', this.trail);
    const index: number[] = [];
    const uvs = new Float32Array(TRAIL_POINTS * 8);
    const slots = new Float32Array(TRAIL_POINTS * 4);
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const a = i * 4;
      const b = ((i + 1) % TRAIL_POINTS) * 4;
      for (const k of [0, 2]) index.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
      for (let v = 0; v < 4; v++) {
        uvs[(a + v) * 2] = v % 2;
        slots[a + v] = i;
      }
    }
    trail.setIndex(index);
    trail.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    trail.setAttribute('slot', new THREE.BufferAttribute(slots, 1));
    const trailMaterial = new THREE.MeshBasicMaterial({
      map: groove, color: snow, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    trailMaterial.onBeforeCompile = (shader) => {
      // The oldest part of the track fades out instead of ending in a cut.
      shader.uniforms.head = this.trailAge;
      shader.vertexShader = shader.vertexShader.replace('void main() {', `attribute float slot;
uniform float head;
varying float vFresh;
void main() {
  vFresh = clamp(mod(slot - head - 2.0, ${TRAIL_POINTS}.0) / 40.0, 0.0, 1.0);`);
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'varying float vFresh;\nvoid main() {')
        .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.a *= vFresh;');
    };
    const trailMesh = new THREE.Mesh(trail, trailMaterial);
    trailMesh.frustumCulled = false;
    trailMesh.renderOrder = 1;

    // Every streak is a thin diamond that faces the camera.
    const streaks = new THREE.BufferGeometry();
    streaks.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FLAKES * 12), 3));
    const streakIndex: number[] = [];
    for (let i = 0; i < FLAKES; i++) {
      const a = i * 4;
      streakIndex.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    streaks.setIndex(streakIndex);
    this.flakes = new THREE.Mesh(
      streaks,
      new THREE.MeshBasicMaterial({ color: snow, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.flakes.frustumCulled = false;
    this.flakes.renderOrder = 4;
    for (let i = 0; i < FLAKES; i++) {
      this.flakeSpots[i * 3] = Math.random() * FLAKE_BOX.x;
      this.flakeSpots[i * 3 + 1] = Math.random() * FLAKE_BOX.y;
      this.flakeSpots[i * 3 + 2] = Math.random() * FLAKE_BOX.z;
    }

    scene.add(sprayMesh, trailMesh, this.flakes);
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

  /** `skis` is false while the racer tumbles, which leaves no ski tracks. */
  update(pose: SkierPose, sim: SkierSim, camera: THREE.Camera, dt: number, skis = true) {
    this.updateSpray(pose, sim, dt);
    this.updateTrail(pose, sim, sim.grounded && skis);
    this.updateFlakes(sim, camera);
  }

  /** A cloud of snow anywhere: big soft puffs with crumbs in between. */
  burst(at: Readonly<Vec3>, vel: Readonly<Vec3>, count: number, spread: number) {
    const position = this.points.array as Float32Array;
    for (let n = 0; n < count; n++) {
      const i = this.nextParticle;
      this.nextParticle = (i + 1) % PARTICLES;
      const k = i * 3;
      position[k] = at.x + Math.random() - 0.5;
      position[k + 1] = at.y + Math.random() * 0.5;
      position[k + 2] = at.z + Math.random() - 0.5;
      this.speeds[k] = vel.x * 0.5 + (Math.random() - 0.5) * spread * 2;
      this.speeds[k + 1] = vel.y * 0.3 + (0.2 + Math.random()) * spread;
      this.speeds[k + 2] = vel.z * 0.5 + (Math.random() - 0.5) * spread * 2;
      this.life[i] = this.fullLife[i] = 0.4 + Math.random() * 0.45;
      this.sizes[i] = (n % 3 ? 0.85 : 0.3) * (0.7 + Math.random() * 0.6);
    }
  }

  private updateSpray(pose: SkierPose, sim: SkierSim, dt: number) {
    if (sim.landings !== this.landings) {
      this.landings = sim.landings;
      const count = clamp((sim.lastImpact - 3) * 3.5, 0, 42);
      // Big soft puffs to both sides, with small crumbs flying out of them.
      for (let i = 0; i < count; i++) {
        this.emit(pose, sim, 0.5, 2 + sim.lastImpact * 0.25, (i % 2 ? 1 : -1) * 3.5, i % 3 ? 0.9 : 0.25);
      }
    }
    if (sim.bumps !== this.bumps) {
      this.bumps = sim.bumps;
      for (let i = 0; i < 45; i++) this.emit(pose, sim, 0.3, 5, 0, i % 3 ? 0.35 : 0.9);
    }
    if (sim.grounded) {
      const slide = Math.abs(Math.sin(sim.slip));
      this.owed += Math.min(sim.speed, 45) * (0.4 + slide * 14) * dt;
      while (this.owed >= 1) {
        this.owed--;
        // Carving throws snow to the outside of the turn.
        this.emit(pose, sim, 0.45, 1 + slide * 5, Math.sin(sim.slip) * 9, 0.22 + slide * Math.random() * 0.9);
      }
    }

    const position = this.points.array as Float32Array;
    const look = this.looks.array as Float32Array;
    for (let i = 0; i < PARTICLES; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      if (this.life[i] <= 0) {
        position[k + 1] = -1e5;
        continue;
      }
      // Puffs swell and thin out; big ones hang in the air longer than crumbs.
      const age = 1 - this.life[i] / this.fullLife[i];
      const size = this.sizes[i];
      look[i * 2] = size * (0.55 + age * 1.1);
      look[i * 2 + 1] = (1 - age) * (size > 0.5 ? 0.6 : 0.95);
      this.speeds[k + 1] -= (size > 0.5 ? 6 : 13) * dt;
      position[k] += this.speeds[k] * dt;
      position[k + 1] += this.speeds[k + 1] * dt;
      position[k + 2] += this.speeds[k + 2] * dt;
    }
    this.points.needsUpdate = true;
    this.looks.needsUpdate = true;
  }

  private emit(pose: SkierPose, sim: SkierSim, follow: number, burst: number, sideways: number, size: number) {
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
    this.life[i] = this.fullLife[i] = 0.35 + Math.random() * 0.4;
    this.sizes[i] = size * (0.7 + Math.random() * 0.6);
  }

  /**
   * The trail is a ring of cross-sections. Zero-width sections at take-off,
   * touchdown and the ring's end make the pieces between them invisible.
   */
  private updateTrail(pose: SkierPose, sim: SkierSim, touching: boolean) {
    if (touching !== this.trailOn) {
      this.advanceTrail();
      this.writeTrail(pose, 0, sim.slip);
      this.trailOn = touching;
      if (touching) this.advanceTrail();
      this.trailX = pose.x;
      this.trailZ = pose.z;
    }
    if (!touching) return;
    this.writeTrail(pose, 1, sim.slip);
    const moved = Math.hypot(pose.x - this.trailX, pose.z - this.trailZ);
    if (moved < TRAIL_STEP) return;
    this.trailX = pose.x;
    this.trailZ = pose.z;
    this.advanceTrail();
    this.writeTrail(pose, 1, sim.slip);
  }

  private advanceTrail() {
    this.trailHead = (this.trailHead + 1) % TRAIL_POINTS;
    // The oldest section shrinks to a point: together with the one before it,
    // which follows the skier, this hides the seam of the ring.
    const oldest = ((this.trailHead + 2) % TRAIL_POINTS) * 12;
    const a = this.trail.array as Float32Array;
    for (let v = 3; v < 12; v++) a[oldest + v] = a[oldest + (v % 3)];
  }

  private writeTrail(pose: SkierPose, width: number, slip: number) {
    this.writeSection(this.trailHead, pose, width, slip);
    this.writeSection((this.trailHead + 1) % TRAIL_POINTS, pose, 0, slip);
    this.trailAge.value = this.trailHead;
    this.trail.needsUpdate = true;
  }

  private writeSection(point: number, pose: SkierPose, width: number, slip: number) {
    const a = this.trail.array as Float32Array;
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    // Skis that slide sideways scrape a broader track.
    const wide = 0.115 + 0.24 * Math.min(1, Math.abs(slip) * 1.3);
    for (let v = 0; v < 4; v++) {
      const across = (v < 2 ? -0.21 : 0.21) + (v % 2 ? wide : -wide) * width;
      const x = pose.x + cos * across;
      const z = pose.z + sin * across;
      const k = point * 12 + v * 3;
      a[k] = x;
      a[k + 1] = this.track.height(x, z) + 0.02;
      a[k + 2] = z;
    }
  }

  /** Snowflakes hang in the air around the camera and stretch into streaks with speed. */
  private updateFlakes(sim: SkierSim, camera: THREE.Camera) {
    const position = this.flakes.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = position.array as Float32Array;
    const { x: cx, y: cy, z: cz } = camera.position;
    const { x: vx, y: vy, z: vz } = sim.vel;
    const stretch = 0.004 + Math.max(0, sim.speed - 18) * 0.0011;
    const nose = 0.0015;
    for (let i = 0; i < FLAKES; i++) {
      // Offsets from the camera.
      const x = wrap(this.flakeSpots[i * 3] - cx, FLAKE_BOX.x);
      const y = wrap(this.flakeSpots[i * 3 + 1] - cy, FLAKE_BOX.y);
      const z = wrap(this.flakeSpots[i * 3 + 2] - cz, FLAKE_BOX.z);
      const far = Math.hypot(x, y, z) || 1;
      // Sideways, as seen from the camera: across both the motion and the line of sight.
      let sx = vy * z - vz * y;
      let sy = vz * x - vx * z;
      let sz = vx * y - vy * x;
      const width = ((0.012 + far * 0.0011) * smoothstep(2.5, 6, far)) / (Math.hypot(sx, sy, sz) || 1);
      sx *= width;
      sy *= width;
      sz *= width;
      const k = i * 12;
      a[k] = cx + x + vx * nose;
      a[k + 1] = cy + y + vy * nose;
      a[k + 2] = cz + z + vz * nose;
      a[k + 3] = cx + x + sx;
      a[k + 4] = cy + y + sy;
      a[k + 5] = cz + z + sz;
      a[k + 6] = cx + x - sx;
      a[k + 7] = cy + y - sy;
      a[k + 8] = cz + z - sz;
      a[k + 9] = cx + x - vx * stretch;
      a[k + 10] = cy + y - vy * stretch;
      a[k + 11] = cz + z - vz * stretch;
    }
    position.needsUpdate = true;
    this.flakes.material.opacity = clamp(0.35 + (sim.speed - 15) / 60, 0.35, 0.8);
  }
}

const wrap = (v: number, size: number) => v - Math.floor(v / size) * size - size / 2;
