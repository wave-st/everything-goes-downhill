import type { EventBus, ItemId, RacerId, RacerView, RaceSetup, RawInput, SkierPose, Track, Vec3 } from '../contracts';
import { SkierSim } from '../sim/skier';

/** What a remote racer's owner decides. Everything else follows from it. */
export type RemoteState = Pick<
  RacerView,
  'pose' | 'vel' | 'grounded' | 'crashed' | 'protectedFor' | 'shieldFor' | 'boostFor' | 'boostMeter' | 'item' | 'finishTime'
>;

/** One racer. Owned by `Race`; everything else sees it as a `RacerView`. */
export class Racer implements RacerView {
  readonly name: string;
  readonly kind: RacerView['kind'];
  readonly hat: string;
  /** May change during a race, such as when another player leaves and a bot takes over. */
  control: RacerView['control'];
  readonly sim: SkierSim;

  crashed = false;
  crashFor = 0;
  /** Something moved this racer during the crash, so they get up where they ended. */
  tumbled = false;
  protectedFor = 0;
  shieldFor = 0;
  boostFor = 0;
  boostMeter = 0;
  item: ItemId | null = null;
  finishTime: number | null = null;
  offTrackFor = 0;
  stuckFor = 0;

  // The latest state from the owner of a remote racer.
  private readonly nextPose: SkierPose;
  private readonly nextVel: Vec3;
  private nextGrounded = true;

  constructor(readonly id: RacerId, setup: RaceSetup['racers'][number], track: Track, events: EventBus) {
    this.name = setup.name;
    this.kind = setup.kind;
    this.hat = setup.hat;
    this.control = setup.control;
    this.sim = new SkierSim(track, events, id);
    this.nextPose = { ...this.sim.pose };
    this.nextVel = { ...this.sim.vel };
  }

  get pose() {
    return this.sim.pose;
  }
  get vel() {
    return this.sim.vel;
  }
  get grounded() {
    return this.sim.grounded;
  }
  get distance() {
    return -this.pose.z;
  }

  setRemote(state: RemoteState) {
    Object.assign(this.nextPose, state.pose);
    Object.assign(this.nextVel, state.vel);
    this.nextGrounded = state.grounded;
    this.crashed = state.crashed;
    this.protectedFor = state.protectedFor;
    this.shieldFor = state.shieldFor;
    this.boostFor = state.boostFor;
    this.boostMeter = state.boostMeter;
    this.item = state.item;
    this.finishTime = state.finishTime;
  }

  /** Copies the latest remote state into the sim. */
  followRemote() {
    this.sim.follow(this.nextPose, this.nextVel, this.nextGrounded);
  }

  /** Advances a racer that this browser owns. */
  step(input: Readonly<RawInput>, dt: number) {
    this.protectedFor = Math.max(0, this.protectedFor - dt);
    this.shieldFor = Math.max(0, this.shieldFor - dt);
    this.boostFor = Math.max(0, this.boostFor - dt);
    this.sim.boosting = this.boostFor > 0;
    this.sim.step(input);
    this.offTrackFor = this.sim.outOfBounds ? this.offTrackFor + dt : 0;
  }
}
