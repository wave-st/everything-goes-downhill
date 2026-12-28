import type { RaceSetup } from '../contracts';
import type { FlowOptions, RaceFlow, Remotes } from '../race/flow';
import type { Race } from '../race/race';

/** How a race started from a screen differs from a plain ride. */
export interface RaceRules extends Omit<FlowOptions, 'remotes'> {
  /** Makes whoever moves the remote racers. */
  remotes?: (race: Race) => Remotes;
  /** The screens decide what happens after the finish. Without it, the ride restarts by itself. */
  managed?: boolean;
  /** Ignores the restart button and key. */
  noRestart?: boolean;
}

/** What screens may do with the game. `main.ts` provides it. */
export interface Game {
  startRace(setup: RaceSetup, rules?: RaceRules): void;
  /** The same race again, at once. */
  restart(): void;
  /** Pops a short message. */
  say(text: string): void;
  readonly flow: RaceFlow | null;
  paused: boolean;
  /** Calls back when the next frame is on screen. */
  onceDrawn(then: () => void): void;
}
