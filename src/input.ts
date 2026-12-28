import type { RawInput } from './sim/controls';

/** Fraction of the width a lone finger must slide past the middle to switch sides. */
const SWITCH_MARGIN = 0.07;

const KEYS: Record<string, 'left' | 'right' | 'both'> = {
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  ArrowDown: 'both',
  KeyS: 'both',
  Space: 'both',
};

/** Collects fingers and keys into left/right flags. */
export class Input {
  readonly state: RawInput = { left: false, right: false, cancel: false, item: false };
  /** True once the player has touched anything. */
  used = false;

  private readonly pointers = new Map<number, 'left' | 'right'>();
  private readonly keys = new Set<string>();

  constructor(private readonly surface: HTMLElement, onRestart: () => void, itemButton: HTMLElement) {
    itemButton.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.state.item = true;
    });

    surface.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try {
        surface.setPointerCapture(e.pointerId);
      } catch {
        // The pointer may already be gone; it will simply end without capture.
      }
      this.used = true;
      this.pointers.set(e.pointerId, this.position(e) < 0.5 ? 'left' : 'right');
      this.refresh();
    });
    surface.addEventListener('pointermove', (e) => {
      // One thumb may slide across the middle. With two fingers down, sides stay fixed.
      const side = this.pointers.get(e.pointerId);
      if (!side || this.pointers.size > 1) return;
      const at = this.position(e);
      const next = at < 0.5 - SWITCH_MARGIN ? 'left' : at > 0.5 + SWITCH_MARGIN ? 'right' : side;
      if (next === side) return;
      this.pointers.set(e.pointerId, next);
      this.refresh();
    });
    surface.addEventListener('pointerup', (e) => {
      if (this.pointers.delete(e.pointerId)) this.refresh();
    });
    surface.addEventListener('pointercancel', (e) => {
      if (this.pointers.has(e.pointerId)) this.letGo();
    });

    // Stop the browser from scrolling, zooming, selecting or opening menus.
    for (const type of ['touchstart', 'touchmove', 'touchend', 'gesturestart', 'wheel']) {
      surface.addEventListener(type, (e) => e.preventDefault(), { passive: false });
    }
    for (const type of ['contextmenu', 'selectstart', 'dragstart']) {
      document.addEventListener(type, (e) => e.preventDefault());
    }

    window.addEventListener('blur', () => this.letGo());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.letGo();
    });

    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyR' && !e.repeat) onRestart();
      if (e.code === 'KeyE' && !e.repeat) this.state.item = true;
      if (!KEYS[e.code]) return;
      e.preventDefault();
      this.used = true;
      this.keys.add(e.code);
      this.refresh();
    });
    window.addEventListener('keyup', (e) => {
      if (this.keys.delete(e.code)) this.refresh();
    });
  }

  /** Call after the simulation has seen the state, so a cancel or an item press lasts one tick. */
  consumed() {
    this.state.cancel = this.state.item = false;
  }

  /** Drops everything without counting as a jump. */
  private letGo() {
    this.pointers.clear();
    this.keys.clear();
    this.refresh();
    this.state.cancel = true;
  }

  private position(e: PointerEvent) {
    return e.clientX / this.surface.clientWidth;
  }

  private refresh() {
    let left = false;
    let right = false;
    for (const side of this.pointers.values()) {
      if (side === 'left') left = true;
      else right = true;
    }
    for (const code of this.keys) {
      const key = KEYS[code];
      if (key !== 'right') left = true;
      if (key !== 'left') right = true;
    }
    this.state.left = left;
    this.state.right = right;
  }
}
