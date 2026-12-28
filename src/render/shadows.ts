import * as THREE from 'three';
import type { SkierPose, Track } from '../contracts';
import { clamp } from '../sim/math';
import { canvasTexture } from './shapes';

/** Every shadow is a small grid that follows the shape of the snow. */
const CELLS = 5;
const ROW = CELLS + 1;
const POINTS = ROW * ROW;

/** A soft shadow under every racer, straight below, to judge landings by. One draw call for all. */
export class Shadows {
  private readonly position: THREE.BufferAttribute;
  private readonly color: THREE.BufferAttribute;

  constructor(scene: THREE.Scene, private readonly track: Track, racers: number) {
    const soft = canvasTexture(64, 64, (ctx) => {
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.4, 'rgba(255,255,255,0.86)');
      g.addColorStop(0.72, 'rgba(255,255,255,0.32)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
    });
    const count = racers * POINTS;
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    // White with a varying opacity; the material adds the blue.
    this.color = new THREE.BufferAttribute(new Float32Array(count * 4).fill(1), 4).setUsage(THREE.DynamicDrawUsage);
    const uvs = new Float32Array(count * 2);
    const index: number[] = [];
    for (let i = 0; i < count; i++) {
      const column = i % ROW;
      const row = Math.floor((i % POINTS) / ROW);
      uvs.set([column / CELLS, row / CELLS], i * 2);
      if (column < CELLS && row < CELLS) index.push(i, i + ROW, i + 1, i + 1, i + ROW, i + ROW + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.position);
    g.setAttribute('color', this.color);
    g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    g.setIndex(index);
    const mesh = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({
        map: soft, color: 0x1d3f78, vertexColors: true, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      }),
    );
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    scene.add(mesh);
  }

  update(racer: number, pose: Readonly<SkierPose>) {
    const up = clamp((pose.y - this.track.height(pose.x, pose.z)) / 9, 0, 1);
    // On the ground it hugs the skier; in the air it grows but stays easy to find.
    const wide = 2 + up * 1.9;
    const long = 2.7 + up * 1.2;
    const strength = 0.6 - up * 0.1;
    const cos = Math.cos(pose.yaw);
    const sin = Math.sin(pose.yaw);
    const position = this.position.array as Float32Array;
    const color = this.color.array as Float32Array;
    for (let i = 0; i < POINTS; i++) {
      const across = ((i % ROW) / CELLS - 0.5) * wide;
      const along = (Math.floor(i / ROW) / CELLS - 0.5) * long;
      const x = pose.x + cos * across - sin * along;
      const z = pose.z + sin * across + cos * along;
      const k = racer * POINTS + i;
      position[k * 3] = x;
      position[k * 3 + 1] = this.track.height(x, z) + 0.03;
      position[k * 3 + 2] = z;
      color[k * 4 + 3] = strength;
    }
    this.position.needsUpdate = true;
    this.color.needsUpdate = true;
  }
}
