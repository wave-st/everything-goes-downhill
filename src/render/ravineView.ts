import * as THREE from 'three';
import type { RaceContext, RaceViewPart, RavineZone, Track } from '../contracts';
import { courseYaw } from '../sim/terrain';
import { FOG_FAR } from './atmosphere';
import type { Stage } from './raceView';
import { disposeTree } from './resources';
import { faceGeometry, poleGeometry, warningTexture } from './signs';

/** Metres before the ravines open at which a pair of signs stands. */
const SIGNS = [75, 40, 5];

/** Warning signs before every ridge. The ravines themselves are part of the snow. */
export class RavineView implements RaceViewPart {
  private readonly root = new THREE.Group();
  private readonly pairs: { zone: RavineZone; signs: THREE.Group }[] = [];
  private track: Track | null = null;

  constructor(private readonly stage: Stage) {
    stage.scene.add(this.root);
  }

  start({ track }: RaceContext) {
    // Only once: a view belongs to one track.
    if (this.track === track) return;
    this.track = track;
    if (track.ravines.length === 0) return;
    const pole = poleGeometry();
    const poleMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
    const face = faceGeometry();
    const faceMaterial = new THREE.MeshBasicMaterial({ map: signTexture(), alphaTest: 0.5, side: THREE.DoubleSide });
    const matrix = new THREE.Matrix4();
    for (const zone of track.ravines) {
      const signs = new THREE.Group();
      const x0 = track.centerX(zone.from);
      signs.position.set(x0, track.baseHeight(x0, -zone.from), -zone.from);
      const poles = new THREE.InstancedMesh(pole, poleMaterial, SIGNS.length * 2);
      const faces = new THREE.InstancedMesh(face, faceMaterial, SIGNS.length * 2);
      SIGNS.forEach((before, i) => {
        const d = zone.from - before;
        for (const side of [0, 1]) {
          const x = track.centerX(d) + (side * 2 - 1) * (track.halfWidth(d) + 1.6);
          matrix.makeRotationY(-courseYaw(track, d))
            .setPosition(x - x0, track.baseHeight(x, -d) - signs.position.y, zone.from - d);
          poles.setMatrixAt(i * 2 + side, matrix);
          faces.setMatrixAt(i * 2 + side, matrix);
        }
      });
      signs.add(poles, faces);
      signs.visible = false;
      this.root.add(signs);
      this.pairs.push({ zone, signs });
    }
  }

  frame() {
    const d = -this.stage.camera.position.z;
    for (let i = 0; i < this.pairs.length; i++) {
      const { zone, signs } = this.pairs[i];
      signs.visible = zone.from - SIGNS[0] < d + FOG_FAR && zone.from > d;
    }
  }

  dispose() {
    this.root.removeFromParent();
    disposeTree(this.root);
  }
}

/** A path between two drops, seen from the front. */
const signTexture = () => warningTexture((ctx) => {
  ctx.beginPath();
  for (const [x, y] of [[24, 60], [38, 60], [44, 96], [50, 96], [54, 48], [74, 48], [78, 96], [84, 96], [90, 60], [104, 60], [64, 106]]) ctx.lineTo(x, y);
  ctx.fill();
  // Down on both sides.
  for (const x of [46, 82]) {
    ctx.beginPath();
    ctx.moveTo(x - 7, 34);
    ctx.lineTo(x + 7, 34);
    ctx.lineTo(x, 46);
    ctx.fill();
  }
});
