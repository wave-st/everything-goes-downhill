/**
 * Every number that shapes how the game feels. Units are metres, seconds and
 * radians. The object is mutable so the `?debug` panel can change it live.
 */
export const TUNING = {
  // Speed
  gravity: 20.32,
  startSpeed: 11,
  drag: 0.00457, // air drag when standing: sets the relaxed top speed
  tuckDrag: 0.0027, // air drag when tucked: sets the tucked top speed
  snowFriction: 0.5,
  wildKeep: 0.85, // share of the speed left in the deep snow beside the track

  // Carving
  carveRate: 2.683, // how fast the skis turn
  carveRamp: 9, // how fast steering builds up and fades out (1/s)
  carveFriction: 2.5, // braking while the skis are sideways to the motion
  grip: 2.625, // how fast motion swings round to the ski heading; low = drifty
  slideKeep: 0.94, // share of the sideways speed that turns back into forward speed
  stallSpeed: 16, // below this the skis are swung downhill, so that nobody gets stuck
  maxTurn: 0.9, // the furthest the skis point away from the course direction

  // Jumping
  stick: 1.15, // crest pull (in gravities) needed to leave the ground; higher = more glued
  jumpMin: 4.5, // quick tap
  jumpMax: 8.5, // full charge
  jumpCharge: 0.45, // tuck time for a full charge
  coyote: 0.13, // may still jump this long after leaving the ground
  jumpBuffer: 0.15, // a jump released this long before landing still counts

  // Air
  airGravity: 0.8, // share of gravity while airborne: lower = floatier
  airDrag: 0.0012,
  airSteer: 3.5,
  spinRate: 6.6,
  flipRate: 7,
  airSpinUp: 11, // how fast spins and flips start and stop (1/s)
  trickLockout: 0.5, // presses this close to landing prepare for the landing instead of starting a trick
  airAssist: 7, // how strongly a released trick finishes upright

  // Landing
  sketchyAngle: 0.6, // landing misalignment that costs a little
  badAngle: 1.15, // landing misalignment that costs a lot
  sketchyKeep: 0.86, // share of speed kept
  badKeep: 0.55,
  bumpKeep: 0.6, // share of speed kept after hitting a tree or rock
  wobbleTime: 1.1,

  // Two-finger handling
  pressGrace: 0.05, // a lone finger waits this long before carving, in case a second is landing
  releaseGrace: 0.12, // after a tuck, a leftover finger waits this long before carving
  jumpWindow: 0.22, // both fingers must lift within this time to jump
  carveJumpTap: 0.6, // while carving, the other side held at most this long is a jump, not a tuck

  // Camera
  camDistance: 7.2,
  camHeight: 2.9,
  camTilt: 0, // degrees the view is turned further down; below 0 it looks further up
  camFov: 60,
  camFovSpeed: 20, // extra field of view at full speed
  camTurn: 4.5, // how fast the camera swings behind the skier
  camDip: 0.16, // landing dip strength
  camLandscapeZoom: 1.7, // how much larger the skier is drawn on a wide screen; portrait is unaffected
};

export type TuningKey = keyof typeof TUNING;

/** Sliders shown in the `?debug` panel: [min, max]. */
export const TUNING_RANGES: Partial<Record<TuningKey, [number, number]>> = {
  gravity: [8, 30],
  drag: [0.001, 0.015],
  tuckDrag: [0.0005, 0.01],
  wildKeep: [0.5, 1],
  carveRate: [0.5, 5],
  carveRamp: [2, 25],
  carveFriction: [0, 25],
  grip: [1, 14],
  stick: [0.2, 3],
  jumpMin: [1, 12],
  jumpMax: [3, 20],
  jumpCharge: [0.05, 1.5],
  airGravity: [0.3, 1.5],
  airSteer: [0, 15],
  spinRate: [2, 14],
  flipRate: [2, 14],
  trickLockout: [0, 1],
  airAssist: [0, 16],
  badAngle: [0.6, 3],
  wobbleTime: [0.2, 3],
  pressGrace: [0, 0.15],
  releaseGrace: [0, 0.3],
  jumpWindow: [0.05, 0.5],
  camDistance: [3, 16],
  camHeight: [1, 9],
  camTilt: [-15, 15],
  camFov: [40, 95],
  camFovSpeed: [0, 45],
  camTurn: [1, 12],
  camDip: [0, 0.6],
  camLandscapeZoom: [1, 2.5],
};
