import * as THREE from 'three';
import type { RaceContext, RacerView, RaceViewPart, Track, Vec3 } from '../contracts';
import { clamp } from '../sim/math';
import { BODY_SCALE, Crashes, P, type Ragdoll } from '../sim/ragdoll';
import type { Character } from './character';
import type { Stage } from './raceView';
import { BODY, type BoneName } from './skierModel';

/** Blinks per second while protected, and the visible share of each. */
const BLINKS = 7;
const BLINK_ON = 0.68;
/** Further from the camera than this, crashes throw no snow (m). */
const SNOW_REACH = 90;

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const LIMBS = (['L', 'R'] as const).map((s) => ({
  arm: `upperArm${s}`, hand: `foreArm${s}`, thigh: `thigh${s}`, shin: `shin${s}`, foot: `foot${s}`,
  shoulderAt: P[`shoulder${s}`], elbowAt: P[`elbow${s}`], handAt: P[`hand${s}`],
  hipAt: P[`hip${s}`], kneeAt: P[`knee${s}`], bootAt: P[`boot${s}`],
} as const));

// Scratch values, shared because racers are drawn one at a time.
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const back = new THREE.Vector3();
const a = new THREE.Vector3();
const b = new THREE.Vector3();
const way = new THREE.Vector3();
const down = new THREE.Vector3();
const chest = new THREE.Quaternion();
const upper = new THREE.Quaternion();
const lower = new THREE.Quaternion();
const turn = new THREE.Quaternion();
const basis = new THREE.Matrix4();
const normal: Vec3 = { x: 0, y: 1, z: 0 };

const FLAT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

/** What flies off in a crash. Sideways speed (m/s), pull down (m/s²) and how soon it stops on snow (1/s). */
const KINDS = {
  ski: { aside: 2, fall: 17, stop: 0.25 },
  pole: { aside: 2, fall: 14, stop: 2.2 },
  hat: { aside: 0, fall: 11, stop: 1.6 },
} as const;

/** A ski, a pole or a hat that flies off. It is a bone of the skier, so it costs nothing extra to draw. */
class Gear {
  private readonly parent: THREE.Object3D;
  private readonly home: THREE.Vector3;
  private readonly at = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly turned = new THREE.Quaternion();
  private spin = 0;
  private lying = false;

  /** `side`: -1 left, 1 right, 0 neither. Loose things hang directly in the `figure`. */
  constructor(
    private readonly kind: keyof typeof KINDS, private readonly bone: THREE.Bone,
    private readonly figure: THREE.Object3D, private readonly side: number,
  ) {
    this.parent = bone.parent!;
    this.home = bone.position.clone();
  }

  /** Flies off from where it was last drawn. */
  release(vel: Readonly<Vec3>, scene: THREE.Scene) {
    const { side } = this;
    this.bone.matrixWorld.decompose(this.at, this.turned, a);
    // From where it was drawn to where that is on the track.
    this.at.sub(a.setFromMatrixPosition(scene.matrixWorld));
    this.figure.add(this.bone);
    this.lying = false;
    this.vel.set(vel.x, 0, vel.z);
    const speed = this.vel.length() || 1;
    // Sideways, seen along the way the racer went.
    this.axis.set(-this.vel.z / speed, 0, this.vel.x / speed);
    this.vel.multiplyScalar(1.05 + Math.random() * 0.25).addScaledVector(this.axis, side * (KINDS[this.kind].aside + Math.random() * 3.5));
    this.vel.y = Math.max(vel.y, -3) + 4 + Math.random() * 3;
    this.spin = 9 + Math.random() * 7;
    if (side === 0) this.axis.set(0.25, 1, 0.1).normalize();
    else this.axis.addScaledVector(UP, (Math.random() - 0.5) * 1.6).normalize();
  }

  putBack() {
    if (this.bone.parent !== this.parent) this.parent.add(this.bone);
    this.bone.position.copy(this.home);
    this.bone.quaternion.identity();
  }

  update(track: Track, origin: THREE.Vector3, dt: number) {
    const { at, vel, turned } = this;
    const kind = KINDS[this.kind];
    vel.y -= kind.fall * dt;
    at.addScaledVector(vel, dt);
    const floor = track.height(at.x, at.z) + 0.04;
    if (at.y < floor) {
      at.y = floor;
      track.normalAt(at.x, at.z, normal);
      const into = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
      if (into < 0) vel.addScaledVector(normal as THREE.Vector3, -into * (into < -4 ? 1.4 : 1));
      // Skis run on by themselves; the hat stays behind.
      vel.multiplyScalar(Math.exp(-kind.stop * dt));
      this.spin *= 0.6;
      if (into > -4) this.lying = true;
      // Flat on the snow, along the way it slides.
      up.set(normal.x, normal.y, normal.z);
      back.copy(vel).negate().addScaledVector(up, vel.dot(up));
      if (back.lengthSq() < 1e-3) back.set(0, -up.z, up.y);
      back.normalize();
      turn.setFromRotationMatrix(basis.makeBasis(right.crossVectors(up, back), up, back));
      // Poles are made hanging down, everything else lying.
      if (this.kind === 'pole') turn.multiply(FLAT);
      if (this.lying) turned.slerp(turn, 1 - Math.exp(-9 * dt));
    }
    if (!this.lying) turned.premultiply(turn.setFromAxisAngle(this.axis, this.spin * dt));
    this.bone.position.copy(at).sub(origin).divideScalar(BODY_SCALE);
    this.bone.quaternion.copy(turned);
  }
}

/** What is going on with one racer on screen. */
interface Show {
  readonly character: Character;
  readonly gear: readonly Gear[];
  down: boolean;
  hits: number;
}

/** Draws everyone who crashed as a floppy body, and blinks them while they are protected. */
export class RagdollView implements RaceViewPart {
  private readonly shows: readonly Show[];
  private crashes: Crashes | null = null;

  constructor(private readonly stage: Stage) {
    this.shows = stage.characters.map((character) => {
      const { torso, skiL, skiR, poleL, poleR, hat } = character.bones;
      const figure = torso.parent!;
      return {
        character, down: false, hits: 0,
        gear: [
          new Gear('ski', skiL, figure, -1), new Gear('ski', skiR, figure, 1),
          new Gear('pole', poleL, figure, -1), new Gear('pole', poleR, figure, 1), new Gear('hat', hat, figure, 0),
        ],
      };
    });
  }

  start(ctx: RaceContext) {
    this.crashes = ctx.system(Crashes);
    for (const show of this.shows) this.tidy(show);
  }

  frame(ctx: RaceContext, dt: number) {
    if (!this.crashes) return;
    for (const racer of ctx.racers) {
      const show = this.shows[racer.id];
      const { body, before, pose } = this.crashes.riders[racer.id];
      if (body.active) {
        if (!show.down) this.fall(show, body, before.vel);
        this.flop(show, body, racer, pose, ctx.track, dt);
        continue;
      }
      if (show.down) {
        this.tidy(show);
        this.snow(racer.pose, racer.vel, 20, 3.5);
      }
      show.character.root.visible = racer.protectedFor <= 0 || (racer.protectedFor * BLINKS) % 1 < BLINK_ON;
    }
  }

  dispose() {
    for (const show of this.shows) this.tidy(show);
  }

  private fall(show: Show, body: Ragdoll, vel: Readonly<Vec3>) {
    show.down = true;
    show.hits = body.hits;
    show.character.root.visible = true;
    for (const gear of show.gear) gear.release(vel, this.stage.scene);
    this.snow(body.center, body.vel, 26, 5);
  }

  private tidy(show: Show) {
    show.down = false;
    show.character.root.visible = true;
    for (const gear of show.gear) gear.putBack();
  }

  private snow(at: Readonly<Vec3>, vel: Readonly<Vec3>, count: number, spread: number) {
    const { camera, effects } = this.stage;
    if (camera.position.distanceToSquared(at as THREE.Vector3) > SNOW_REACH * SNOW_REACH) return;
    effects.burst(at, vel, count, spread);
  }

  /** Puts every bone where the body's points are. `pose` is the racer's place at the last tick. */
  private flop(show: Show, body: Ragdoll, racer: RacerView, pose: Readonly<Vec3>, track: Track, dt: number) {
    const { root, flipper, bones } = show.character;
    const p = body.points;
    if (body.hits !== show.hits) {
      show.hits = body.hits;
      this.snow(body.center, body.vel, clamp(body.lastHit * 1.2, 6, 18), 2 + body.lastHit * 0.2);
    }
    root.quaternion.identity();
    flipper.rotation.x = 0;

    // --- Chest: right, up and back from the four corners of the body ---
    read(p, P.shoulderR, right).add(read(p, P.hipR, a)).sub(read(p, P.shoulderL, b)).sub(read(p, P.hipL, a));
    read(p, P.shoulderL, up).add(read(p, P.shoulderR, a)).sub(read(p, P.hipL, a)).sub(read(p, P.hipR, a)).normalize();
    right.addScaledVector(up, -right.dot(up)).normalize();
    back.crossVectors(right, up);
    chest.setFromRotationMatrix(basis.makeBasis(right, up, back));
    down.copy(up).negate();
    local(body, P.hipL, a);
    local(body, P.hipR, b);
    bones.torso.position.addVectors(a, b).multiplyScalar(0.5);
    bones.torso.quaternion.copy(chest);

    // --- The head hangs from the neck ---
    read(p, P.shoulderL, a).add(read(p, P.shoulderR, b)).multiplyScalar(0.5);
    read(p, P.head, way).sub(a).normalize().applyQuaternion(turn.copy(chest).invert());
    bones.head.quaternion.setFromUnitVectors(UP, way);

    for (const limb of LIMBS) {
      stretch(bones, body, limb.arm, limb.shoulderAt, limb.elbowAt, chest, down, upper);
      way.copy(DOWN).applyQuaternion(upper);
      stretch(bones, body, limb.hand, limb.elbowAt, limb.handAt, upper, way, lower);
      stretch(bones, body, limb.thigh, limb.hipAt, limb.kneeAt, chest, down, upper);
      way.copy(DOWN).applyQuaternion(upper);
      stretch(bones, body, limb.shin, limb.kneeAt, limb.bootAt, upper, way, lower);
      // The boot continues the shin.
      const foot = bones[limb.foot];
      foot.quaternion.copy(lower);
      foot.position.set(0, -BODY.shin - BODY.ankle, -0.02).applyQuaternion(lower).add(bones[limb.shin].position);
    }

    // The body is as new as the last tick, but the racer is drawn a little earlier.
    a.set(racer.pose.x - pose.x, racer.pose.y - pose.y, racer.pose.z - pose.z);
    if (a.lengthSq() > 4) a.set(0, 0, 0);
    root.position.set(body.center.x, body.center.y, body.center.z).add(a);
    for (const gear of show.gear) gear.update(track, root.position, dt);
  }
}

/** Hangs one bone between two points. `rest` is the direction it hangs in when it turns with `parent` only. */
function stretch(
  bones: Record<BoneName, THREE.Bone>, body: Ragdoll, name: BoneName, from: number, to: number,
  parent: THREE.Quaternion, rest: THREE.Vector3, out: THREE.Quaternion,
) {
  const bone = bones[name];
  local(body, from, bone.position);
  local(body, to, b).sub(bone.position).normalize();
  bone.quaternion.copy(out.setFromUnitVectors(rest, b).multiply(parent));
}

const read = (p: Float64Array, i: number, out: THREE.Vector3) => out.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);

/** A point as seen from the middle of the body, at the size of the model. */
const local = (body: Ragdoll, i: number, out: THREE.Vector3) =>
  read(body.points, i, out).sub(body.center as THREE.Vector3).divideScalar(BODY_SCALE);
