import type { Obstacle } from '../sim/obstacles';
import type { Kicker } from '../sim/terrain';

/** What the scenery needs to know about the course. `world.ts` fills it in from the sim. */
export interface Slope {
  /** Finish line, and the stretch of ground that is drawn, in metres down the course. */
  length: number;
  start: number;
  end: number;
  halfWidth(d: number): number;
  centerX(d: number): number;
  /** Heading of the course (0 = -z, positive = right). */
  yaw(d: number): number;
  /** Ground without and with the kickers, exactly as the physics has it. */
  baseHeight(x: number, z: number): number;
  height(x: number, z: number): number;
  kickers: readonly Kicker[];
  obstacles: readonly Obstacle[];
}
