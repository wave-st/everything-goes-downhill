import * as THREE from 'three';
import { clamp, ease, lerp } from '../sim/math';
import type { SkierPose, SkierSim } from '../sim/skier';
import { merge, paint } from './shapes';

const JACKET = 0xff4f5e;
const PANTS = 0x2b3a67;
const SKIN = 0xffc69a;
const YELLOW = 0xffcb2e;
const HIP = 0.72;
/** Flips turn around the middle of the body. */
const WAIST = 0.95;
const UP = new THREE.Vector3(0, 1, 0);

/** The skier: a few merged, vertex-coloured parts posed by code. Faces -z. */
export class Character {
  readonly root = new THREE.Group();

  private readonly flipper = new THREE.Group();
  private readonly leaner = new THREE.Group();
  private readonly legs: THREE.Mesh;
  private readonly torso: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly arms: [THREE.Mesh, THREE.Mesh];
  private readonly scarf: THREE.Mesh[] = [];

  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly wantedUp = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private air = 0;
  private lean = 0;
  /** Spring that squashes the body on landing. */
  private squash = 0;
  private squashSpeed = 0;
  private time = 0;
  private landings = 0;

  constructor() {
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const mesh = (parts: THREE.BufferGeometry[]) => new THREE.Mesh(merge(parts), material);

    const skis = mesh(
      [-0.2, 0.2].flatMap((x) => [
        paint(new THREE.BoxGeometry(0.17, 0.05, 1.75).translate(x, 0.06, -0.05), YELLOW),
        paint(new THREE.BoxGeometry(0.17, 0.05, 0.3).rotateX(0.6).translate(x, 0.13, -1.03), 0xff5a36),
        paint(new THREE.BoxGeometry(0.22, 0.2, 0.4).translate(x, 0.18, 0), 0xf3f6ff),
      ]),
    );
    this.legs = mesh(
      [-1, 1].map((side) =>
        paint(new THREE.CapsuleGeometry(0.15, 0.42, 3, 8).rotateZ(side * 0.07).translate(side * 0.18, 0.36, 0), PANTS),
      ),
    );
    this.legs.position.y = 0.15;

    this.torso = mesh([
      paint(new THREE.CapsuleGeometry(0.31, 0.32, 4, 10).scale(1, 1, 0.85).translate(0, 0.36, 0), JACKET),
      paint(new THREE.BoxGeometry(0.42, 0.46, 0.2).translate(0, 0.42, 0.29), YELLOW),
      paint(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 10).scale(1, 1, 0.88).translate(0, 0.08, 0), 0xffffff),
    ]);

    this.head = mesh([
      paint(new THREE.SphereGeometry(0.3, 12, 8), SKIN),
      paint(new THREE.SphereGeometry(0.34, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.56).translate(0, 0.03, 0.02), 0x2f7df6),
      paint(new THREE.TorusGeometry(0.31, 0.055, 6, 14).rotateX(Math.PI / 2).translate(0, 0.02, 0), 0xffffff),
      paint(new THREE.SphereGeometry(0.13, 8, 6).translate(0, 0.42, 0.02), 0xffffff),
      paint(new THREE.BoxGeometry(0.44, 0.17, 0.16).translate(0, -0.02, -0.24), 0x20242e),
    ]);
    this.head.position.y = 0.98;
    this.torso.add(this.head);

    const arm = (side: number) => {
      const m = mesh([
        paint(new THREE.CapsuleGeometry(0.11, 0.36, 3, 8).translate(0, -0.24, 0), JACKET),
        paint(new THREE.SphereGeometry(0.15, 8, 6).translate(0, -0.55, 0), 0x20242e),
        paint(new THREE.CylinderGeometry(0.018, 0.018, 1.05, 4).rotateX(1.1).translate(0, -0.75, 0.42), 0xe6ebf5),
      ]);
      m.position.set(side * 0.34, 0.62, 0);
      this.torso.add(m);
      return m;
    };
    this.arms = [arm(-1), arm(1)];

    let parent: THREE.Object3D = this.torso;
    for (let i = 0; i < 3; i++) {
      const piece = mesh([paint(new THREE.BoxGeometry(0.17 - i * 0.02, 0.05, 0.36).translate(0, 0, 0.18), YELLOW)]);
      piece.position.set(i === 0 ? 0.08 : 0, i === 0 ? 0.74 : 0, i === 0 ? 0.22 : 0.33);
      parent.add(piece);
      this.scarf.push(piece);
      parent = piece;
    }

    this.leaner.add(skis, this.legs, this.torso);
    this.leaner.position.y = -WAIST;
    this.flipper.add(this.leaner);
    this.flipper.position.y = WAIST;
    this.flipper.rotation.order = 'YXZ';
    this.root.add(this.flipper);
    this.root.scale.setScalar(1.12);
  }

  reset(sim: SkierSim) {
    this.up.set(sim.normal.x, sim.normal.y, sim.normal.z);
    this.air = this.lean = this.squash = this.squashSpeed = 0;
    this.landings = sim.landings;
  }

  update(pose: SkierPose, sim: SkierSim, dt: number) {
    this.time += dt;
    const t = this.time;
    const speed = Math.min(sim.speed / 40, 1.3);

    this.air += ((sim.grounded ? 0 : 1) - this.air) * ease(sim.grounded ? 14 : 7, dt);
    if (sim.landings !== this.landings) {
      this.landings = sim.landings;
      this.squashSpeed += clamp(sim.lastImpact * 0.45, 0, 7);
    }
    // Stay stable even when a frame takes long.
    const h = Math.min(dt, 1 / 30);
    this.squashSpeed += (-190 * this.squash - 15 * this.squashSpeed) * h;
    this.squash = clamp(this.squash + this.squashSpeed * h, -0.25, 0.75);

    // Stand on the slope; in the air, come halfway up from it.
    this.wantedUp.set(sim.normal.x, sim.normal.y, sim.normal.z);
    if (!sim.grounded) this.wantedUp.lerp(UP, 0.35);
    this.up.lerp(this.wantedUp, ease(sim.grounded ? 20 : 4, dt)).normalize();
    this.root.position.set(pose.x, pose.y, pose.z);
    this.root.quaternion.setFromUnitVectors(UP, this.up);
    this.root.quaternion.multiply(this.turn.setFromAxisAngle(UP, -pose.yaw));

    const wobble = pose.wobble;
    const shake = Math.sin(t * 23) * wobble;
    const wantedLean = -(pose.steer * 0.42 + clamp(sim.slip, -0.8, 0.8) * -0.35) * (1 - this.air * 0.6);
    this.lean += (wantedLean - this.lean) * ease(12, dt);
    this.flipper.rotation.x = pose.pitch;
    this.leaner.rotation.z = this.lean + shake * 0.28;

    const crouch = clamp(pose.tuck * 0.42 + this.squash + this.air * 0.14 + Math.abs(this.lean) * 0.2, -0.1, 0.68);
    this.legs.scale.y = 1 - crouch;
    this.torso.position.y = 0.15 + HIP * (1 - crouch * 0.95);
    this.torso.position.z = crouch * 0.18;
    const bend = 0.18 + pose.tuck * 0.95 + this.squash * 0.7 - this.air * (1 - pose.tuck) * 0.12;
    this.torso.rotation.set(-bend, shake * 0.4, -this.lean * 0.5 + shake * 0.3);
    this.head.rotation.set(bend * 0.8, -shake * 0.5, 0);

    // Arms: forward when cruising, back when tucked, flapping when airborne or in trouble.
    const flap = Math.sin(t * 17) * (this.air * (1 - pose.tuck) * 0.4 + wobble * 1.1);
    const spread = 0.42 + this.air * (1 - pose.tuck) * 1.25 + wobble * 0.9;
    const swing = lerp(0.75, 0.55, this.air) - pose.tuck * 0.35;
    this.arms[0].rotation.set(swing + wobble * Math.sin(t * 19), 0, -spread - flap + this.lean * 0.6);
    this.arms[1].rotation.set(swing - wobble * Math.sin(t * 21), 0, spread + flap * 0.9 + this.lean * 0.6);

    this.scarf.forEach((piece, i) => {
      const wave = Math.sin(t * (9 + speed * 9) - i * 1.1);
      piece.rotation.x = (i === 0 ? bend : 0) + 0.35 * (1 - speed) + wave * 0.24;
      piece.rotation.y = Math.sin(t * 11 - i) * 0.18;
    });
  }
}
