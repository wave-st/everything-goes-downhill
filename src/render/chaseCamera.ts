import * as THREE from 'three';
import { TUNING as T } from '../tuning';
import { clamp, ease, smoothstep } from '../sim/math';
import { filledHeight } from '../sim/ravine';
import type { SkierPose, SkierSim } from '../sim/skier';
import type { Track } from '../contracts';
import { courseYaw } from '../sim/terrain';

const CLEARANCE = 1.3;
/** While the racer tumbles the camera follows this loosely, and afterwards it glides back this fast (1/s). */
const TUMBLE_FOLLOW = 7;
const GLIDE_BACK = 9;
/** A longer way than this back to the racer (m) is a cut instead. */
const LONGEST_GLIDE = 25;

/** Follows the direction of travel (not the skis), so spins do not spin the view. */
export class ChaseCamera {
  readonly camera = new THREE.PerspectiveCamera(T.camFov, 1, 0.3, 1000);

  private readonly turn = new THREE.Matrix4();
  private dirX = 0;
  private dirZ = -1;
  /** Smoothed climb per metre of the travel direction. */
  private slope = -0.35;
  private y = 0;
  private ySpeed = 0;
  private fast = 0;
  /** Smoothed height above the snow. */
  private high = 0;
  private dip = 0;
  private dipSpeed = 0;
  private landings = 0;
  /** 0 up to a square screen, 1 on a clearly wide one. */
  private wide = 0;
  /** The racer was tumbling in the last frame. */
  crashed = false;
  /** What the camera really follows: the racer, or something calmer near a tumbling one. */
  private readonly focus: SkierPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, steer: 0, tuck: 0, wobble: 0 };
  private readonly focusVel = new THREE.Vector3();
  /** From the racer to the focus. */
  private readonly offset = new THREE.Vector3();
  private readonly target = new THREE.Vector3();

  constructor(private readonly track: Track) {}

  resize(width: number, height: number) {
    this.camera.aspect = width / height;
    this.wide = smoothstep(1, 1.6, this.camera.aspect);
  }

  reset(sim: SkierSim) {
    this.crashed = false;
    this.offset.set(0, 0, 0);
    const h = Math.hypot(sim.vel.x, sim.vel.z) || 1;
    this.dirX = sim.vel.x / h;
    this.dirZ = sim.vel.z / h;
    this.slope = -0.35;
    this.fast = this.high = this.dip = this.dipSpeed = 0;
    this.landings = sim.landings;
    this.y = this.wantedY(sim.pose);
    this.ySpeed = sim.vel.y;
  }

  /**
   * Wide screens have little height, so there the skier is drawn larger. High jumps
   * ease off, to fit both the skier and the shadow.
   */
  private get zoom() {
    return 1 + ((T.camLandscapeZoom - 1) * this.wide) / (1 + this.high * 0.1);
  }

  private wantedY(pose: SkierPose) {
    // Follow most of a jump but not all of it, so the skier visibly rises and the ground stays in view.
    const ground = filledHeight(this.track, pose.x, pose.z);
    // Lowered less than it moves closer, so that the skier does not hide the slope ahead.
    const zoom = this.zoom;
    return ground + (pose.y - ground) * 0.85 - (this.slope * T.camDistance) / zoom + T.camHeight / Math.sqrt(zoom);
  }

  /** The point to follow. Exactly the racer, except during a tumble and shortly after it. */
  private follow(pose: SkierPose, sim: SkierSim, dt: number, crashed: boolean) {
    const { focus, focusVel, offset } = this;
    if (crashed) {
      if (!this.crashed) {
        focusVel.set(sim.vel.x, sim.vel.y, sim.vel.z);
        offset.set(0, 0, 0);
      }
      // The speed settles smoothly, and the distance to the body fades: no bounce reaches the view.
      const k = ease(TUMBLE_FOLLOW, dt);
      offset.x += (focusVel.x - sim.vel.x) * dt;
      offset.y += (focusVel.y - sim.vel.y) * dt;
      offset.z += (focusVel.z - sim.vel.z) * dt;
      offset.multiplyScalar(1 - ease(TUMBLE_FOLLOW * 0.5, dt));
      focusVel.x += (sim.vel.x - focusVel.x) * k;
      focusVel.y += (sim.vel.y - focusVel.y) * k;
      focusVel.z += (sim.vel.z - focusVel.z) * k;
    } else {
      if (this.crashed) {
        offset.set(focus.x - pose.x, focus.y - pose.y, focus.z - pose.z);
        if (offset.length() > LONGEST_GLIDE) this.reset(sim);
      }
      offset.multiplyScalar(1 - ease(GLIDE_BACK, dt));
      if (offset.lengthSq() < 1e-6) offset.set(0, 0, 0);
      focusVel.set(sim.vel.x, sim.vel.y, sim.vel.z);
    }
    this.crashed = crashed;
    Object.assign(focus, pose);
    focus.x += offset.x;
    focus.y += offset.y;
    focus.z += offset.z;
    return focus;
  }

  update(racer: SkierPose, sim: SkierSim, dt: number, crashed = false) {
    const pose = this.follow(racer, sim, dt, crashed);
    const vel = this.focusVel;
    // A tumbling body may bounce anywhere: then turn calmly towards where the course goes.
    const course = courseYaw(this.track, -pose.z);
    const vx = crashed ? Math.sin(course) : vel.x;
    const vz = crashed ? -Math.cos(course) : vel.z;
    const h = Math.hypot(vx, vz);
    if (crashed || h > 1) {
      const k = ease(crashed ? 1.5 : T.camTurn, dt);
      this.dirX += (vx / h - this.dirX) * k;
      this.dirZ += (vz / h - this.dirZ) * k;
      const n = Math.hypot(this.dirX, this.dirZ) || 1;
      this.dirX /= n;
      this.dirZ /= n;
      const ahead = 10;
      const behind = filledHeight(this.track, pose.x - this.dirX * ahead, pose.z - this.dirZ * ahead);
      const front = filledHeight(this.track, pose.x + this.dirX * ahead, pose.z + this.dirZ * ahead);
      this.slope += (clamp((front - behind) / (2 * ahead), -0.8, 0.2) - this.slope) * ease(3, dt);
    }
    this.fast += (smoothstep(12, 48, sim.speed) - this.fast) * ease(3, dt);

    const gap = pose.y - filledHeight(this.track, pose.x, pose.z);
    this.high += (clamp(gap, 0, 14) - this.high) * ease(5, dt);

    // A damped spring in y smooths rollers; matching the vertical speed avoids lag.
    const step = Math.min(dt, 1 / 30);
    this.ySpeed += ((this.wantedY(pose) - this.y) * 90 + (vel.y - this.ySpeed) * 19) * step;
    this.y += this.ySpeed * step;

    if (sim.landings !== this.landings) {
      this.landings = sim.landings;
      this.dipSpeed -= Math.min(sim.lastImpact, 22) * T.camDip * 3;
    }
    this.dipSpeed += (-130 * this.dip - 14 * this.dipSpeed) * step;
    this.dip += this.dipSpeed * step;

    const camera = this.camera;
    const portrait = clamp(1.25 - camera.aspect, 0, 0.8);
    const distance = (T.camDistance * (1 + portrait * 0.12)) / this.zoom + this.high * 0.45;
    const x = pose.x - this.dirX * distance;
    const z = pose.z - this.dirZ * distance;
    const floor = filledHeight(this.track, x, z) + CLEARANCE;
    if (this.y < floor) {
      this.y = floor;
      this.ySpeed = Math.max(this.ySpeed, vel.y);
    }
    camera.position.set(x, Math.max(this.y + this.dip, floor), z);

    // Look ahead down the slope. High jumps tilt the view further down, because
    // the shadow on the snow must stay visible to judge the landing.
    const look = 9 + this.fast * 5;
    this.target.set(
      pose.x + this.dirX * look,
      pose.y + this.slope * look + 1.1 - this.high * (0.5 + portrait * 0.4 + this.wide * 0.12) + this.dip * 0.5,
      pose.z + this.dirZ * look,
    );
    camera.up.set(-this.dirZ * pose.steer * 0.045, 1, this.dirX * pose.steer * 0.045);
    // Not camera.lookAt: that reckons with where the scene has been moved to.
    camera.quaternion.setFromRotationMatrix(this.turn.lookAt(camera.position, this.target, camera.up));
    camera.rotateX((-T.camTilt * Math.PI) / 180);
    camera.fov = T.camFov + portrait * 24 + this.fast * T.camFovSpeed;
    camera.updateProjectionMatrix();
  }
}
