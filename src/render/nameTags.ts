import * as THREE from 'three';
import type { RaceContext, RaceViewPart } from '../contracts';
import { clamp } from '../sim/math';
import type { Stage } from './raceView';

/** Metres above the skis. */
const ABOVE = 2.9;
/** Share of the distance that a tag is high, so that far ones stay readable, and its limits in metres. */
const SIZE = 0.045;
const MIN_SIZE = 0.55;
const MAX_SIZE = 3;
const FAR = 170;
const WIDTH = 256;
const HEIGHT = 48;

interface Tag {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  name: string;
}

/** The names of the others, floating above them. One draw call each. */
export class NameTags implements RaceViewPart {
  private readonly tags: Tag[];

  constructor(private readonly stage: Stage) {
    this.tags = stage.characters.map(() => {
      const canvas = document.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: texture, depthWrite: false, fog: false, toneMapped: false }),
      );
      sprite.visible = false;
      sprite.renderOrder = 5;
      stage.scene.add(sprite);
      return { sprite, canvas, texture, name: '' };
    });
  }

  start(ctx: RaceContext) {
    for (const racer of ctx.racers) if (racer.id !== ctx.localId) write(this.tags[racer.id], racer.name);
  }

  frame(ctx: RaceContext) {
    const { camera } = this.stage;
    for (const racer of ctx.racers) {
      const { sprite } = this.tags[racer.id];
      const { x, y, z } = racer.pose;
      sprite.position.set(x, y + ABOVE, z);
      const distance = camera.position.distanceTo(sprite.position);
      sprite.visible = racer.id !== ctx.localId && distance < FAR;
      const size = clamp(distance * SIZE, MIN_SIZE, MAX_SIZE);
      sprite.scale.set((size * WIDTH) / HEIGHT, size, 1);
    }
  }

  dispose() {
    for (const { sprite, texture } of this.tags) {
      this.stage.scene.remove(sprite);
      texture.dispose();
      sprite.material.dispose();
    }
  }
}

function write(tag: Tag, name: string) {
  if (tag.name === name) return;
  tag.name = name;
  const ctx = tag.canvas.getContext('2d')!;
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  ctx.font = "800 30px ui-rounded, 'Baloo 2', Nunito, system-ui, Roboto, sans-serif";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#22315c';
  ctx.strokeText(name, WIDTH / 2, HEIGHT / 2, WIDTH - 12);
  ctx.fillStyle = '#fff6e8';
  ctx.fillText(name, WIDTH / 2, HEIGHT / 2, WIDTH - 12);
  tag.texture.needsUpdate = true;
}
