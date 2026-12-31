/**
 * The counters of one part of the board. Some of them count addresses, and one that nobody uses any more would keep them
 * for as long as the program runs. So the maintenance turns all of them, and a new one is among them by itself.
 */
export class Limiters {
  readonly #all: WindowLimiter[] = [];

  make(limit: number, windowMs: number): WindowLimiter {
    const limiter = new WindowLimiter(limit, windowMs);
    this.#all.push(limiter);
    return limiter;
  }

  turn(now: number): void {
    for (const limiter of this.#all) limiter.turn(now);
  }
}

/** A fixed-window counter in memory. It smooths bursts; the durable limits live in the store. */
export class WindowLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  #window = -1;
  #counts = new Map<string, number>();

  constructor(limit: number, windowMs: number, maxKeys = 10_000) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#maxKeys = maxKeys;
  }

  /** Counts a use that costs this much, unless the rest of the limit is too small for it. */
  take(key: string, now: number, cost = 1): boolean {
    if (!this.fits(key, now, cost)) return false;
    this.add(key, now, cost);
    return true;
  }

  /** Whether that much is left, without counting. */
  fits(key: string, now: number, cost: number): boolean {
    this.turn(now);
    return (this.#counts.get(key) ?? 0) + cost <= this.#limit;
  }

  /** Who has at least so many, and more than one in `oneIn` of all together. */
  above({ least, oneIn }: { least: number; oneIn: number }, now: number): string[] {
    this.turn(now);
    const counts = [...this.#counts];
    const all = counts.reduce((sum, [, count]) => sum + count, 0);
    return counts.flatMap(([key, count]) => (count >= least && count * oneIn > all ? [key] : []));
  }

  /** Corrects the count when something turned out to cost more or less than was counted. */
  add(key: string, now: number, cost: number): void {
    this.turn(now);
    // A full table forgets the oldest key. Refusing new ones would let anybody with many addresses lock out the rest.
    if (!this.#counts.has(key) && this.#counts.size >= this.#maxKeys)
      this.#counts.delete(this.#counts.keys().next().value!);
    this.#counts.set(key, Math.max(0, (this.#counts.get(key) ?? 0) + cost));
  }

  /** How many it remembers, also when they do not matter any more. */
  get size(): number {
    return this.#counts.size;
  }

  /** Forgets everything that no longer matters. Counting does this as well, but may not happen for a long time. */
  turn(now: number): void {
    const window = Math.floor(now / this.#windowMs);
    if (window === this.#window) return;
    this.#window = window;
    this.#counts.clear();
  }
}
