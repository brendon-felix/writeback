/** One reading of a pointer, in window pixels and milliseconds. */
export type InkSample = { x: number; y: number; pressure: number; time: number };
/** A reading of a tablet pen taken by the desktop app, for webviews that report pens as plain mice. */
export type PenSample = InkSample & { phase: 'down' | 'move' | 'up'; eraser: boolean };

const ease = (elapsed: number, over: number) => 1 - Math.exp(-elapsed / over);

/**
 * Turns pressure and speed into the pressure saved with each point of a stroke,
 * where .5 draws the chosen thickness. Speed is measured on screen over real
 * time, so ink looks the same at any zoom and any report rate.
 */
export class Ink {
  private last?: InkSample;
  private speed = 0;
  private value = .5;
  /** How far ink has soaked in under a pen held still, from 0 to 1. */
  private pool = 0;
  private measured = false;

  constructor(private pen: boolean) {}

  add(sample: InkSample): number {
    // Browsers give exactly .5 for a pen that can't measure pressure.
    if (this.pen && sample.pressure > 0 && sample.pressure !== .5) this.measured = true;
    const { last } = this;
    if (!last) {
      this.last = sample;
      return this.value = this.measured ? this.target(sample.pressure) : .5;
    }
    const elapsed = sample.time - last.time;
    // Readings can share a timestamp. Their distance counts towards the next one.
    if (!(elapsed >= 1)) return this.value;
    const speed = Math.hypot(sample.x - last.x, sample.y - last.y) / elapsed;
    this.speed += (speed - this.speed) * ease(elapsed, 30);
    if (this.pen) this.pool += this.speed < .04 ? (1 - this.pool) * ease(elapsed, 600) : -this.pool * ease(elapsed, 80);
    // A hand presses faster than it means to change speed, so pressure follows more closely.
    this.value += (this.target(sample.pressure) - this.value) * ease(elapsed, this.measured ? 14 : 60);
    this.last = sample;
    return this.value;
  }

  private target(pressure: number): number {
    // Without pressure, speed alone shapes the line.
    if (!this.measured) return (.2 + .48 * Math.exp(-this.speed / 1.1)) * (1 + .2 * this.pool);
    // Ordinary writing uses the lower third of a pen's range, so give that most of the response.
    // Writing moves at about .3 pixels per millisecond and a quick line at 2 or more, which halves it.
    const flow = Math.min(1, Math.max(0, pressure)) ** .65 * (.45 + .7 * Math.exp(-this.speed / 1.1));
    return Math.min(1, flow) * (1 + .2 * this.pool);
  }
}

/** One touch of a tablet pen, from down to up. */
export class PenContact {
  private waiting: InkSample[] = [];
  readonly received = performance.now();
  used = false;
  constructor(readonly start: PenSample) { this.waiting.push(start); }
  get eraser() { return this.start.eraser; }
  add(sample: InkSample) { this.waiting.push(sample); }
  /** The readings since the last call. */
  take(): InkSample[] { return this.waiting.splice(0); }
}

/** Pairs the desktop app's pen readings with the mouse events the webview makes of them. */
export class TabletPen {
  private contacts: PenContact[] = [];

  receive(sample: PenSample) {
    if (sample.phase === 'down') this.contacts = [...this.contacts.slice(-7), new PenContact(sample)];
    // Lifting reports no pressure, which says nothing about the ink before it.
    else if (sample.phase === 'move') this.contacts.at(-1)?.add(sample);
  }

  /** The pen touch behind a press, if a pen made it. The webview may deliver the press a little later. */
  press(event: { pointerType: string; clientX: number; clientY: number }): PenContact | undefined {
    if (event.pointerType !== 'mouse') return;
    const now = performance.now();
    const index = this.contacts.findIndex(({ start, received, used }) => !used && now - received < 1000 && Math.hypot(start.x - event.clientX, start.y - event.clientY) < 2);
    if (index < 0) return;
    const contact = this.contacts[index];
    // Its later readings may still be arriving, so keep it but never match it twice.
    this.contacts = this.contacts.slice(index);
    contact.used = true;
    return contact;
  }
}
