import * as THREE from 'three';
import { OBSTACLES } from '../sim/obstacles';
import {
  COURSE_END, COURSE_LENGTH, COURSE_START, KICKERS, TRACK_HALF_WIDTH, baseHeight, centerX, courseYaw, height,
} from '../sim/terrain';
import { addLight, addSky } from './atmosphere';
import { addProps } from './props';
import type { Slope } from './slope';
import { addSnow } from './snow';

/** Builds everything static. The returned function keeps the scenery in step with the camera. */
export function buildWorld(scene: THREE.Scene): (camera: THREE.Camera) => void {
  // The only place where the scenery meets the sim.
  const slope: Slope = {
    length: COURSE_LENGTH,
    start: COURSE_START,
    end: COURSE_END,
    halfWidth: () => TRACK_HALF_WIDTH,
    centerX,
    yaw: courseYaw,
    baseHeight,
    height,
    kickers: KICKERS,
    obstacles: OBSTACLES,
  };

  addLight(scene);
  const updaters = [addSnow(scene, slope), addProps(scene, slope), addSky(scene)];
  return (camera) => {
    for (const update of updaters) update(camera);
  };
}
