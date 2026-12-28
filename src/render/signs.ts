import * as THREE from 'three';
import { canvasTexture, merge, paint } from './shapes';

const SIGN_HEIGHT = 3.1;

/** One pole of a warning sign. */
export function poleGeometry() {
  // Striped like the poles beside mountain roads.
  const parts = Array.from({ length: 6 }, (_, i) => (
    paint(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6, 1, true).translate(0, 0.05 + i * 0.5, -0.06), i % 2 ? 0xfff6e8 : 0x22315c)
  ));
  return merge(parts);
}

export const faceGeometry = () => new THREE.PlaneGeometry(2.9, 2.9).translate(0, SIGN_HEIGHT, 0.03);

/** The usual warning: a yellow diamond, with a picture in dark blue drawn on 128 x 128 pixels. */
export const warningTexture = (picture: (ctx: CanvasRenderingContext2D) => void) => canvasTexture(128, 128, (ctx) => {
  const diamond = (r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(64, 64 - r);
    ctx.lineTo(64 + r, 64);
    ctx.lineTo(64, 64 + r);
    ctx.lineTo(64 - r, 64);
    ctx.fill();
  };
  diamond(63, '#22315c');
  diamond(56, '#ffc42b');
  ctx.fillStyle = '#22315c';
  picture(ctx);
});
