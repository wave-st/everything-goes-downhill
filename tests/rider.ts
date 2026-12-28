import type { RawInput, Track } from '../src/contracts';
import { clamp, wrapAngle } from '../src/sim/math';
import { hasFallen, isOffPath } from '../src/sim/ravine';
import { SkierSim, TICK } from '../src/sim/skier';

export interface Flight { d: number; far: number; airtime: number; speed: number }
export interface Ride {
  sim: SkierSim;
  flights: Flight[];
  respawns: number;
  /** Where the rider left the path of a ridge and fell. */
  falls: number[];
  slowest: number; // longest time below 6 m/s
  /** Time at which each distance was first reached, one entry per metre. */
  passed: number[];
}
interface Options { jump?: boolean; tuck?: boolean }

/** A plain rider with normal inputs: follows the piste, avoids what is ahead, takes the kickers. */
export function makeRider(track: Track, { jump = false, tuck = true }: Options = {}) {
  const obstacles = [...track.obstacles].sort((a, b) => b.z - a.z);
  let first = 0;
  return (sim: SkierSim): RawInput => {
    const { pose, vel, speed, distance: d } = sim;
    if (!sim.grounded) return { left: false, right: false, cancel: false };
    while (first > 0 && -obstacles[first - 1].z > d) first--;
    while (first < obstacles.length && -obstacles[first].z < d - 2) first++;
    const ahead = 10 + speed * 0.6;
    const lip = track.kickers.find((k) => k.d > d - 0.5 && k.d < d + 75);
    if (jump && lip && lip.d - d < 1.2) return { left: false, right: false, cancel: false };
    const room = track.halfWidth(d + ahead) - 2;
    const here = pose.x - track.centerX(d);
    let best = 0;
    let least = Infinity;
    for (let u = -room; u <= room; u += 1) {
      let cost = Math.abs(u - here) * 0.05 + Math.abs(u) * 0.04 + (lip ? Math.abs(u - lip.u) : 0);
      for (let i = first; i < obstacles.length && -obstacles[i].z < d + 75; i++) {
        const o = obstacles[i];
        const gap = Math.abs(o.x - track.centerX(-o.z) - u) - o.radius - 0.45;
        if (gap < 1.6) cost += (1.6 - Math.max(0, gap)) * 6 * (1.2 - (-o.z - d) / 75);
      }
      if (cost < least) [least, best] = [cost, u];
    }
    // Point the skis along the way a moment ahead, turned a little towards the chosen line.
    const soon = d + speed * 0.35;
    const way = Math.atan(track.centerX(soon + 1) - track.centerX(soon));
    const drift = wrapAngle(Math.atan2(vel.x, -vel.z) - way) * 0.4;
    const off = wrapAngle(way + clamp(Math.atan((best - here) / ahead), -0.4, 0.4) - drift - pose.yaw);
    const straight = tuck && Math.abs(off) <= 0.05;
    return { left: off < -0.05 || straight, right: off > 0.05 || straight, cancel: false };
  };
}

export function ride(track: Track, player: (sim: SkierSim) => RawInput, maxTime = 200): Ride {
  const sim = new SkierSim(track);
  const flights: Flight[] = [];
  const passed: number[] = [];
  const falls: number[] = [];
  let [respawns, slowest, slow, offFor, takeOff, speed, safe] = [0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < maxTime && !sim.finished; t += TICK) {
    const { landings, grounded } = sim;
    if (grounded) [takeOff, speed] = [sim.distance, sim.speed];
    sim.step(player(sim));
    if (sim.landings > landings && sim.airtime > 0.3) flights.push({ d: takeOff, far: sim.distance - takeOff, airtime: sim.airtime, speed });
    if (!Number.isFinite(sim.pose.y + sim.speed)) throw new Error(`not finite after ${t} s`);
    slow = sim.speed < 6 ? slow + TICK : 0;
    slowest = Math.max(slowest, slow);
    while (passed.length <= clamp(sim.distance, 0, track.length)) passed.push(t);
    // What the race does with riders who fall into a ravine or leave the track.
    if (!isOffPath(track, sim.pose.x, sim.pose.z)) safe = sim.distance;
    else if (hasFallen(track, sim.pose)) {
      falls.push(safe);
      sim.recover(safe, 0);
      respawns++;
    }
    offFor = sim.outOfBounds ? offFor + TICK : 0;
    if (offFor > 0.6) {
      sim.respawn();
      respawns++;
    }
  }
  return { sim, flights, respawns, falls, slowest, passed };
}
