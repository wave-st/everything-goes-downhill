import { TUNING as T } from '../tuning';
import { clamp } from './math';

/** What the fingers or keys are doing right now. */
export interface RawInput {
  left: boolean;
  right: boolean;
  /** Touches were taken away (pointercancel, blur): let go without jumping. */
  cancel: boolean;
  /** Use the held item. True for one tick per press. */
  item?: boolean;
}

/**
 * Turns two on/off inputs into carve / tuck / jump / flip.
 *
 * Fingers never land or lift together, so a lone finger is ambiguous for a
 * moment. On the way down it may be the first half of a tuck; on the way up it
 * may be the second half of a jump. Both cases wait briefly before carving.
 */
export class Controls {
  /** -1 left, 1 right, 0 none. */
  steer = 0;
  tuck = false;
  flip = false;
  /** Set for exactly one tick when a jump is released; holds the charge 0..1. */
  jump: number | null = null;
  /** The jump came from letting go of a flip, so it must not be buffered. */
  jumpWasFlip = false;

  private aloneFor = 0;
  private tuckFor = 0;
  private looseFor = 0;
  /** The side that was already carving when the tuck began, or 0. */
  private carvedBefore = 0;
  /** The current hold began in the air with time to spare. */
  private flipping = false;

  reset() {
    this.steer = 0;
    this.tuck = this.flip = this.flipping = this.jumpWasFlip = false;
    this.jump = null;
    this.aloneFor = this.tuckFor = this.looseFor = this.carvedBefore = 0;
  }

  /** `landingIn` is the expected time to touchdown; 0 on the ground. */
  update(input: RawInput, landingIn: number, dt: number) {
    this.jump = null;
    if (input.cancel) {
      this.reset();
      return;
    }
    const both = input.left && input.right;
    const side = both ? 0 : input.left ? -1 : input.right ? 1 : 0;
    const carving = this.steer;
    this.steer = 0;

    if (both) {
      if (!this.tuck) {
        this.tuck = true;
        this.carvedBefore = carving;
        this.tuckFor = 0;
        this.flipping = landingIn > T.trickLockout;
      }
      this.tuckFor += dt;
      this.looseFor = 0;
    } else if (this.tuck) {
      this.looseFor += dt;
      if (side === 0) {
        if (this.looseFor <= T.jumpWindow) {
          this.jump = clamp(this.tuckFor / T.jumpCharge, 0, 1);
          this.jumpWasFlip = this.flipping && this.tuckFor > 0.2;
        }
        this.tuck = false;
        this.aloneFor = 0;
      } else if (side === this.carvedBefore && this.tuckFor <= T.carveJumpTap) {
        // Carving, and the other side was only tapped: jump and keep the turn.
        this.jump = clamp(this.tuckFor / T.jumpCharge, 0, 1);
        this.jumpWasFlip = this.flipping && this.tuckFor > 0.2;
        this.tuck = false;
        this.steer = side;
        this.aloneFor = T.pressGrace;
      } else {
        if (this.looseFor > T.releaseGrace) this.steer = side;
        if (this.looseFor > T.jumpWindow) this.tuck = false;
        this.aloneFor = T.pressGrace;
      }
    } else if (side !== 0) {
      this.aloneFor += dt;
      if (this.aloneFor > T.pressGrace) this.steer = side;
    } else {
      this.aloneFor = 0;
    }

    // A tuck carried off a jump stays a tuck; only a fresh press in the air flips.
    if (landingIn === 0) this.flipping = false;
    this.flip = both && this.flipping;
  }
}
