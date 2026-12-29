import * as THREE from 'three';
import type { Track } from '../contracts';
import { addLight, addSky, lookOf } from './atmosphere';
import { addProps } from './props';
import { addSnow } from './snow';

/**
 * Builds the scenery around the start. The returned function keeps it around the
 * camera: call it in every frame, before drawing.
 */
export function buildWorld(scene: THREE.Scene, track: Track, isNight = false): (camera: THREE.Camera) => void {
  const look = lookOf(isNight);
  addLight(scene, look);
  const strips = [addSnow(scene, track), ...addProps(scene, track)];
  const moveSky = addSky(scene, look);
  for (const strip of strips) strip.update(0);
  return (camera) => {
    moveSky(camera);
    for (const strip of strips) strip.update(-camera.position.z);
    // One small piece of work per frame is plenty, even at full speed.
    for (const strip of strips) if (strip.prepare()) break;
  };
}
