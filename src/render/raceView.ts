import * as THREE from 'three';
import type { RaceContext, RacerView, RaceViewPart, SkierPose, Track } from '../contracts';
import type { Race } from '../race/race';
import type { Racer } from '../race/racer';
import { lerp } from '../sim/math';
import { lookOf } from './atmosphere';
import { Character } from './character';
import { ChaseCamera } from './chaseCamera';
import { Effects } from './effects';
import { disposeTree } from './resources';
import { Shadows } from './shadows';
import { OUTFITS } from './skierModel';
import { buildWorld } from './world';

/**
 * Graphics chips count in small numbers, and shake skiers who are kilometres from
 * the origin. So the whole scene is moved back in steps of this many metres.
 */
const ORIGIN_STEP = 256;

/** What a view part may use to draw. Whatever it adds to the scene, it removes in `dispose`. */
export interface Stage {
  /** Moved as a whole now and then: positions in it are those of the track, but `matrixWorld` is not. */
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  /** One for every racer, by id. */
  readonly characters: readonly Character[];
  readonly effects: Effects;
  readonly isNight: boolean;
}

/** Draws races with a fixed number of racers on one track. Restarting reuses everything. */
export class RaceView implements Stage {
  readonly scene = new THREE.Scene();
  readonly characters: readonly Character[];

  private readonly moveWorld: (camera: THREE.Camera) => void;
  private readonly chase: ChaseCamera;
  readonly effects: Effects;
  private readonly shadows: Shadows;
  private readonly parts: readonly RaceViewPart[];

  private race!: Race;
  /** The race as it is drawn: the same, but with poses between two ticks. */
  private drawn!: RaceContext;

  constructor(
    readonly track: Track, racerCount: number, parts: readonly ((stage: Stage) => RaceViewPart)[], readonly isNight = false,
  ) {
    this.moveWorld = buildWorld(this.scene, track, isNight);
    this.chase = new ChaseCamera(track);
    this.scene.add(this.chase.camera);
    this.characters = Array.from({ length: racerCount }, (_, i) => new Character(OUTFITS[i % OUTFITS.length]));
    for (const character of this.characters) this.scene.add(character.root);
    this.shadows = new Shadows(this.scene, track, racerCount);
    this.effects = new Effects(this.scene, track, lookOf(isNight).loose);
    this.parts = parts.map((make) => make(this));
  }

  get camera() {
    return this.chase.camera;
  }

  /** Shows a new race, which must have the track and number of racers this was made for. */
  start(race: Race) {
    this.race = race;
    // Everything is inherited from the real racer and stays live; only the pose is its own.
    const racers = race.racers.map(
      (racer): RacerView => Object.create(racer, { pose: { value: { ...racer.pose } } }),
    );
    this.drawn = Object.create(race, { racers: { value: racers } });
    for (const racer of race.racers) this.reset(racer);
    race.events.on((e) => {
      if (e.type === 'respawn') this.reset(race.racers[e.racer], true);
    });
    for (const part of this.parts) part.start(this.drawn);
  }

  resize(width: number, height: number) {
    this.chase.resize(width, height);
  }

  /** `blend` is how far the present lies between the last two ticks, 0..1. */
  frame(blend: number, dt: number) {
    const { racers, localId } = this.race;
    for (const racer of racers) {
      const { prev, pose } = racer.sim;
      const drawn: SkierPose = this.drawn.racers[racer.id].pose;
      for (const key in drawn) {
        const k = key as keyof SkierPose;
        drawn[k] = lerp(prev[k], pose[k], blend);
      }
      this.characters[racer.id].update(drawn, racer.sim, dt);
      this.shadows.update(racer.id, drawn);
    }
    const { pose } = this.drawn.racers[localId];
    const { sim, crashed } = racers[localId];
    this.chase.update(pose, sim, dt, crashed);
    this.effects.update(pose, sim, this.camera, dt, !crashed);
    this.moveWorld(this.camera);
    const { x, y, z } = this.camera.position;
    this.scene.position.set(x, y, z).divideScalar(-ORIGIN_STEP).round().multiplyScalar(ORIGIN_STEP);
    for (const part of this.parts) part.frame(this.drawn, dt);
  }

  dispose() {
    for (const part of this.parts) part.dispose();
    disposeTree(this.scene);
  }

  /** After a jump in position: nothing may glide or draw a line to the new place. */
  private reset(racer: Racer, respawn = false) {
    this.characters[racer.id].reset(racer.sim);
    if (racer.id !== this.race.localId) return;
    // After a tumble the camera glides back by itself.
    if (!respawn || !this.chase.crashed) this.chase.reset(racer.sim);
    this.effects.reset(racer.sim);
  }
}
