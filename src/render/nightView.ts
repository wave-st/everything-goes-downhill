import * as THREE from 'three';
import type { RaceContext, RaceViewPart, Track } from '../contracts';
import { isInLane } from '../sim/avalanche';
import { FOG_FAR } from './atmosphere';
import { FLAG_CHUNK } from './props';
import type { Stage } from './raceView';
import { disposeTree } from './resources';
import { canvasTexture } from './shapes';

/** Every second pair of flags along the piste carries a torch (m). */
const TORCH_STEP = 40;
/** Where a flame sits on a flag pole, and a lamp on a racer. */
const POLE_TOP = 2.05;
const LAMP = { up: 1.75, back: 0.3 };
/** The headlamp shines from above and behind the racer, or the snow would hardly catch any of it. */
const HEADLAMP = { up: 5, back: 3, ahead: 24, power: 34, reach: 75, angle: 0.5 };

/** Lights for races at night: torches, a headlamp for the player, and lamps on the others. Adds nothing by day. */
export class NightView implements RaceViewPart {
  private readonly root = new THREE.Group();
  private readonly beam = new THREE.SpotLight(0xffe9bf, HEADLAMP.power, HEADLAMP.reach, HEADLAMP.angle, 0.8, 0.8);
  private readonly torches = new THREE.BufferGeometry();
  /** Distance of every pair of torches, in order. */
  private readonly torchAt: number[] = [];
  /** Number of torches up to and including each pair; some places have only one. */
  private readonly torchCount: number[] = [];
  private readonly lamps = new THREE.BufferGeometry();
  private track: Track | null = null;

  constructor(private readonly stage: Stage) {
    if (!stage.isNight) return;
    // From the start: another light later would mean compiling every material again.
    this.root.add(this.beam, this.beam.target);
    stage.scene.add(this.root);
  }

  start({ track, racers }: RaceContext) {
    // Only once: a view belongs to one track and number of racers.
    if (!this.stage.isNight || this.track === track) return;
    this.track = track;
    const spots: number[] = [];
    for (let from = 0; from < track.length; from += FLAG_CHUNK) {
      for (let d = from; d < Math.min(from + FLAG_CHUNK, track.length); d += TORCH_STEP) {
        for (const side of [-1, 1]) {
          const u = side * (track.halfWidth(d) + 1.5);
          const x = track.centerX(d) + u;
          // The same rule as for the flags themselves.
          if (!isInLane(track.avalanches, d, u, 0.6)) spots.push(x, track.baseHeight(x, -d) + POLE_TOP, -d);
        }
        this.torchAt.push(d);
        this.torchCount.push(spots.length / 3);
      }
    }
    this.torches.setAttribute('position', new THREE.Float32BufferAttribute(spots, 3));
    this.lamps.setAttribute('position', new THREE.BufferAttribute(new Float32Array(racers.length * 3), 3));
    const points = (geometry: THREE.BufferGeometry, color: string, size: number) => {
      const mesh = new THREE.Points(geometry, new THREE.PointsMaterial({
        map: glowTexture(color), size, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
      }));
      mesh.frustumCulled = false;
      // On top of the sky.
      mesh.renderOrder = 3;
      this.root.add(mesh);
    };
    points(this.torches, '255,120,30', 3.4);
    points(this.lamps, '255,225,160', 1.5);
  }

  frame({ racers, localId }: RaceContext) {
    if (!this.stage.isNight) return;
    const near = -this.stage.camera.position.z;
    const { torchAt, torchCount } = this;
    let first = 0;
    let last = 0;
    for (let i = 0; i < torchAt.length && torchAt[i] < near + FOG_FAR; i++) {
      if (torchAt[i] < near - 5) first = torchCount[i];
      last = torchCount[i];
    }
    this.torches.setDrawRange(first, last - first);

    const lamps = this.lamps.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < racers.length; i++) {
      const { pose, crashed } = racers[i];
      const { x, y, z, yaw } = pose;
      // Your own would only be in the way.
      const isOn = i !== localId && !crashed;
      lamps.setXYZ(i, x - Math.sin(yaw) * LAMP.back, isOn ? y + LAMP.up : -1e5, z + Math.cos(yaw) * LAMP.back);
    }
    lamps.needsUpdate = true;

    // Along the way of the skier, not the skis: those turn round in the air.
    const { pose, vel } = racers[localId];
    const speed = Math.hypot(vel.x, vel.z);
    const dx = speed > 1 ? vel.x / speed : 0;
    const dz = speed > 1 ? vel.z / speed : -1;
    this.beam.position.set(pose.x - dx * HEADLAMP.back, pose.y + HEADLAMP.up, pose.z - dz * HEADLAMP.back);
    const x = pose.x + dx * HEADLAMP.ahead;
    const z = pose.z + dz * HEADLAMP.ahead;
    this.beam.target.position.set(x, this.track!.baseHeight(x, z), z);
  }

  dispose() {
    this.root.removeFromParent();
    this.beam.dispose();
    disposeTree(this.root);
    this.torches.dispose();
    this.lamps.dispose();
  }
}

/** A bright middle in a soft halo. */
const glowTexture = (color: string) => canvasTexture(64, 64, (ctx) => {
  const halo = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  halo.addColorStop(0, 'rgba(255,255,255,1)');
  halo.addColorStop(0.14, `rgba(${color},0.9)`);
  halo.addColorStop(0.35, `rgba(${color},0.3)`);
  halo.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 64, 64);
});
