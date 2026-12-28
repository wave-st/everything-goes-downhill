import * as THREE from 'three';
import { clamp, ease, smoothstep } from '../sim/math';
import type { SkierPose, SkierSim } from '../sim/skier';
import { BODY, DEFAULT_OUTFIT, SCARF, buildSkier, type BoneName, type Outfit } from './skierModel';

const SCALE = 1.12;
/** Flips turn around the middle of the body. */
const WAIST = 0.95;
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);

// Scratch values, shared because poses are worked out one at a time.
const from = new THREE.Vector3();
const to = new THREE.Vector3();
const joint = new THREE.Vector3();
const reach = new THREE.Vector3();
const axisX = new THREE.Vector3();
const axisY = new THREE.Vector3();
const axisZ = new THREE.Vector3();
const basis = new THREE.Matrix4();

/** The skier, posed by code. One draw call per racer. Faces -z. */
export class Character {
  readonly root = new THREE.Group();

  private readonly flipper = new THREE.Group();
  private readonly bones: Record<BoneName, THREE.Bone>;
  private readonly limbs: { arm: THREE.Bone[]; leg: THREE.Bone[]; pole: THREE.Bone; foot: THREE.Bone }[];
  private readonly scarf: THREE.Bone[];

  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly wantedUp = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly hips = new THREE.Vector3();
  private air = 0;
  private lean = 0;
  /** How much of a flip or a spin is going on, 0..1, and the angles it is measured from. */
  private flip = 0;
  private spin = 0;
  private lastPitch = 0;
  private lastYaw = 0;
  /** Spring that squashes the body on landing. */
  private squash = 0;
  private squashSpeed = 0;
  /** Springs that let the pompom and scarf trail behind sideways moves. */
  private sway = 0;
  private swaySpeed = 0;
  private time = 0;
  private landings = 0;

  constructor(outfit: Outfit = DEFAULT_OUTFIT) {
    const { mesh, bones } = buildSkier(outfit);
    this.bones = bones;
    this.limbs = (['L', 'R'] as const).map((s) => ({
      arm: [bones[`upperArm${s}`], bones[`foreArm${s}`]],
      leg: [bones[`thigh${s}`], bones[`shin${s}`]],
      pole: bones[`pole${s}`],
      foot: bones[`foot${s}`],
    }));
    this.scarf = SCARF.map((name) => bones[name]);
    bones.torso.rotation.order = 'YXZ';

    mesh.position.y = -WAIST;
    this.flipper.add(mesh);
    this.flipper.position.y = WAIST;
    this.root.add(this.flipper);
    this.root.scale.setScalar(SCALE);
  }

  reset(sim: SkierSim) {
    this.up.set(sim.normal.x, sim.normal.y, sim.normal.z);
    this.air = this.lean = this.squash = this.squashSpeed = this.sway = this.swaySpeed = 0;
    this.flip = this.spin = 0;
    this.lastPitch = sim.pose.pitch;
    this.lastYaw = sim.pose.yaw;
    this.landings = sim.landings;
  }

  update(pose: SkierPose, sim: SkierSim, dt: number) {
    this.time += dt;
    const t = this.time;
    const speed = Math.min(sim.speed / 40, 1.3);
    // Stay stable even when a frame takes long.
    const h = Math.min(dt, 1 / 30);

    this.air += ((sim.grounded ? 0 : 1) - this.air) * ease(sim.grounded ? 14 : 7, dt);
    if (sim.landings !== this.landings) {
      this.landings = sim.landings;
      this.squashSpeed += clamp(sim.lastImpact * 0.45, 0, 7);
    }
    this.squashSpeed += (-190 * this.squash - 15 * this.squashSpeed) * h;
    this.squash = clamp(this.squash + this.squashSpeed * h, -0.25, 0.75);

    // Rotation speeds tell a flip or a spin from an ordinary jump.
    const pitchRate = dt > 0 ? Math.abs(pose.pitch - this.lastPitch) / dt : 0;
    const yawRate = dt > 0 ? Math.abs(pose.yaw - this.lastYaw) / dt : 0;
    this.lastPitch = pose.pitch;
    this.lastYaw = pose.yaw;
    const flying = sim.grounded ? 0 : 1;
    this.flip += (flying * smoothstep(1.5, 5, pitchRate) - this.flip) * ease(9, dt);
    this.spin += (flying * smoothstep(1.5, 5, yawRate) - this.spin) * ease(8, dt);

    // Stand on the slope; in the air, come halfway up from it.
    this.wantedUp.set(sim.normal.x, sim.normal.y, sim.normal.z);
    if (!sim.grounded) this.wantedUp.lerp(UP, 0.35);
    this.up.lerp(this.wantedUp, ease(sim.grounded ? 20 : 4, dt)).normalize();
    // A little above the physics, so that the skis stay on top of the drawn snow and their own shadow.
    this.root.position.set(pose.x, pose.y, pose.z).addScaledVector(this.up, 0.03);
    this.root.quaternion.setFromUnitVectors(UP, this.up);
    this.root.quaternion.multiply(this.turn.setFromAxisAngle(UP, -pose.yaw));
    this.flipper.rotation.x = pose.pitch;

    const wantedLean = -(pose.steer * 0.42 + clamp(sim.slip, -0.8, 0.8) * -0.35) * (1 - this.air * 0.6);
    const oldLean = this.lean;
    this.lean += (wantedLean - this.lean) * ease(12, dt);
    this.swaySpeed += ((oldLean - this.lean) * 90 - 130 * this.sway * h - 9 * this.swaySpeed * h);
    this.sway = clamp(this.sway + this.swaySpeed * h, -0.9, 0.9);

    this.poseBody(pose, t, speed);
  }

  private poseBody(pose: SkierPose, t: number, speed: number) {
    const { torso, head, pom } = this.bones;
    const { air, flip, lean, hips } = this;
    const wobble = pose.wobble;
    const shake = Math.sin(t * 23) * wobble;
    const ground = 1 - air;
    const tuck = pose.tuck * (1 - flip);
    const open = air * (1 - tuck) * (1 - flip);
    // Knees work a little all the time, more when going fast.
    const chatter = Math.sin(t * 31) * 0.012 * speed * ground;

    // Hips: lower when crouching, and inside the turn.
    const crouch = clamp(
      0.1 + tuck * 0.36 + this.squash * 0.75 + Math.abs(lean) * 0.2 + flip * 0.3 + open * 0.06 + chatter, 0, 0.62);
    const high = BODY.hipHeight * (1 - crouch);
    const tilt = lean + shake * 0.28;
    hips.set(-Math.sin(tilt) * high, Math.cos(tilt) * high + open * 0.06, 0.06 + crouch * 0.34);
    torso.position.copy(hips);
    const bend = 0.28 + tuck * 0.98 + this.squash * 0.7 + flip * 0.55 - open * 0.2;
    // The shoulders stay more level than the hips and look down the hill.
    torso.rotation.set(-bend, shake * 0.4 + lean * 0.35 * ground, tilt * 0.55 + shake * 0.3);
    head.rotation.set(bend * 0.78, -shake * 0.5 + lean * 0.35, -tilt * 0.35);
    pom.rotation.set(-this.squashSpeed * 0.05 + 0.12 * speed, 0, this.sway * 0.8 + Math.sin(t * 13) * 0.05 * speed);

    this.poseLimbs(-1, 0, pose, t, tuck, open);
    this.poseLimbs(1, 1, pose, t, tuck, open);

    for (let i = 0; i < this.scarf.length; i++) {
      const piece = this.scarf[i];
      const wave = Math.sin(t * (8 + speed * 9) - i * 1.15);
      // It hangs when slow and streams out straight when fast.
      const hang = (i === 0 ? bend + 0.2 : 0.12) + 0.3 * (1 - Math.min(speed, 1)) - open * 0.12;
      piece.rotation.x = hang + wave * (0.1 + i * 0.07);
      piece.rotation.y = this.sway * 0.35 + Math.sin(t * 10.5 - i * 0.9) * (0.08 + i * 0.05);
    }
  }

  private poseLimbs(side: number, i: number, pose: SkierPose, t: number, tuck: number, open: number) {
    const { torso } = this.bones;
    const { air, flip, lean, hips } = this;
    const { arm, leg, pole, foot } = this.limbs[i];
    const wobble = pose.wobble;
    const flail = Math.sin(t * 19 + i * 2.1);

    // --- Skis and legs ---
    const edge = clamp(lean * 0.85, -0.5, 0.5) * (1 - air);
    // In a turn the inside ski slides ahead.
    const ahead = -side * lean * 0.3;
    const apart = 0.185 + tuck * 0.02 + open * 0.05 + wobble * 0.08 * (1 + flail);
    foot.position.set(
      side * apart,
      Math.abs(edge) * 0.09 + open * (0.05 + 0.05 * Math.sin(t * 7 + i * 2.6)) + flip * 0.26,
      ahead + flip * -0.06,
    );
    foot.rotation.set(
      open * (0.12 + 0.07 * Math.sin(t * 6 + i * 3)) + flip * 0.1,
      -side * (open * 0.1 + wobble * 0.1 * (1 - air)) + wobble * flail * 0.12,
      edge - side * open * 0.12,
    );
    from.set(side * BODY.hipSide, 0, 0).applyQuaternion(torso.quaternion).add(hips);
    to.set(0, BODY.ankle, 0.02).applyQuaternion(foot.quaternion).add(foot.position);
    reach.set(side * 0.22, 0.1, -1);
    bendLimb(leg[0], leg[1], from, to, BODY.thigh, BODY.shin, reach, -1);

    // --- Arms: hand targets in the frame of the chest ---
    from.set(side * BODY.shoulderSide, BODY.shoulderHeight, 0);
    to.set(side * 0.47, 0.18, -0.24);
    to.lerp(reach.set(side * 0.17, 0.33, -0.4), tuck);
    to.lerp(reach.set(side * 0.78, 0.6 + 0.12 * Math.sin(t * 15 + i * 2.4), -0.04), open);
    to.lerp(reach.set(side * 0.34, 0.02, -0.36), flip);
    // Balance: the arm on the inside of the turn drops, the other one lifts.
    to.y -= side * -lean * 0.32 * (1 - tuck);
    if (wobble > 0.01) {
      reach.set(side * 0.62, 0.5 + 0.4 * flail, -0.2 + 0.4 * Math.cos(t * 17 + i * 2));
      to.lerp(reach, Math.min(1, wobble * 1.4));
    }
    from.applyQuaternion(torso.quaternion).add(hips);
    to.applyQuaternion(torso.quaternion).add(hips);
    reach.set(side * 0.8, -0.5, 0.55);
    bendLimb(arm[0], arm[1], from, to, BODY.upperArm, BODY.foreArm, reach, 1);

    // --- Poles hang back from the hands ---
    reach.set(side * 0.2, -0.72, 0.66);
    reach.lerp(axisX.set(side * 0.03, -0.06, 1), tuck);
    reach.lerp(axisX.set(side * 0.45, -0.75, 0.35 + 0.2 * Math.sin(t * 9 + i)), open);
    reach.lerp(axisX.set(side * 0.35, 0.1, 0.9), flip);
    reach.x += wobble * flail * 0.6;
    pole.position.copy(to);
    pole.quaternion.setFromUnitVectors(DOWN, reach.normalize());
  }
}

/**
 * Points two bones from `start` to `end`, bending the joint towards `bend`.
 * Limbs are modelled straight down; `front` says which way along z the joint bends.
 * `end` moves closer when it is out of reach.
 */
function bendLimb(
  upper: THREE.Bone, lower: THREE.Bone, start: THREE.Vector3, end: THREE.Vector3,
  a: number, b: number, bend: THREE.Vector3, front: 1 | -1,
) {
  axisY.subVectors(end, start);
  const far = axisY.length() || 1e-4;
  const length = clamp(far, Math.abs(a - b) + 0.05, a + b - 0.002);
  axisY.divideScalar(far);
  end.copy(start).addScaledVector(axisY, length);
  const along = (a * a - b * b + length * length) / (2 * length);
  const out = Math.sqrt(Math.max(0, a * a - along * along));
  axisZ.copy(bend).addScaledVector(axisY, -bend.dot(axisY)).normalize();
  joint.copy(start).addScaledVector(axisY, along).addScaledVector(axisZ, out);
  bend.copy(axisZ);
  aim(upper, start, joint, bend, front);
  aim(lower, joint, end, bend, front);
}

function aim(bone: THREE.Bone, start: THREE.Vector3, end: THREE.Vector3, bend: THREE.Vector3, front: 1 | -1) {
  axisY.subVectors(start, end).normalize();
  axisZ.copy(bend).multiplyScalar(front);
  axisZ.addScaledVector(axisY, -axisZ.dot(axisY)).normalize();
  axisX.crossVectors(axisY, axisZ);
  bone.position.copy(start);
  bone.quaternion.setFromRotationMatrix(basis.makeBasis(axisX, axisY, axisZ));
}
