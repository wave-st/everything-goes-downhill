import type { EventBus, GameEvent } from '../contracts';

/** Calls every listener at once, in the order in which they were added. */
export class Bus implements EventBus {
  private readonly listeners = new Set<(event: GameEvent) => void>();

  emit(event: GameEvent) {
    for (const listener of this.listeners) listener(event);
  }

  on(listener: (event: GameEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  clear() {
    this.listeners.clear();
  }
}
