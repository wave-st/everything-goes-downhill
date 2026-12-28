import * as THREE from 'three';
import type { Track } from '../contracts';
import { addLight, addSky } from './atmosphere';
import { addProps } from './props';
import { addSnow } from './snow';

/** Builds everything static. The returned function keeps the scenery in step with the camera. */
export function buildWorld(scene: THREE.Scene, track: Track): (camera: THREE.Camera) => void {
  addLight(scene);
  const updaters = [addSnow(scene, track), addProps(scene, track), addSky(scene)];
  return (camera) => {
    for (const update of updaters) update(camera);
  };
}
