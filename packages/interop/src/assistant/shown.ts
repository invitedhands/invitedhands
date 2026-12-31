import { tracesIn } from './private.ts';

/** What the assistant was shown. Our own note of it, so nobody has to believe what the assistant says it read. */

export type SideName = 'before' | 'after';

export interface ShownFile {
  side: SideName;
  path: string;
  /** How many lines the file has. */
  total: number;
  /** From which line to which, both included, in order and without overlap. */
  lines: [number, number][];
  /** Whether a line was too long to be shown to its end. */
  cut: boolean;
}

export class Shown {
  readonly #files = new Map<string, ShownFile>();
  /** Every path of which a line was shown, also when an edit made it another text since then. */
  readonly opened = new Set<string>();
  /** Whole addresses, sign for sign. A beginning is not enough: a stranger could leave the end open for private words. */
  readonly #traces = new Set<string>();

  /** Every text that is given out, to know later which addresses come from there. */
  text(text: string): void {
    for (const trace of tracesIn(text)) this.#traces.add(trace);
  }

  /** Of a text, only the addresses that also stand in what was given out. */
  textWithin(text: string, given: string): void {
    const seen = new Set(tracesIn(given));
    for (const trace of tracesIn(text)) if (seen.has(trace)) this.#traces.add(trace);
  }

  readonly had = (trace: string): boolean => this.#traces.has(trace);

  /** Whether an address of a person, or a folder with anything in it, stood in a text that was given out. */
  mentions(word: string): boolean {
    const plain = (text: string): string => text.toLowerCase().replace(/[\\/]+/g, '/');
    const wanted = plain(word).replace(/\/$/, '');
    return [...this.#traces].map(plain).some((trace) => trace === wanted || trace.startsWith(`${wanted}/`));
  }

  lines(side: SideName, path: string, from: number, to: number, total: number, cut: boolean): void {
    const file = this.get(side, path) ?? { side, path, total, lines: [], cut: false };
    const merged: [number, number][] = [];
    const ranges = to >= from ? [...file.lines, [from, to] as [number, number]] : file.lines;
    for (const [start, end] of ranges.sort(([a], [b]) => a - b)) {
      const last = merged.at(-1);
      if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    this.#files.set(`${side}:${path}`, { ...file, lines: merged, cut: file.cut || cut });
    if (to >= from) this.opened.add(path);
  }

  get(side: SideName, path: string): ShownFile | undefined {
    return this.#files.get(`${side}:${path}`);
  }

  /** After an edit, what was shown before is another text. */
  forget(side: SideName, path: string): void {
    this.#files.delete(`${side}:${path}`);
  }

  /** The first line between the two that was not shown yet, or null. */
  firstUnseen(side: SideName, path: string, from: number, to: number): number | null {
    const file = this.get(side, path);
    if (!file) return from;
    let next = from;
    for (const [start, end] of file.lines) {
      if (start > next) break;
      next = Math.max(next, end + 1);
    }
    return next > to ? null : next;
  }

  all(): ShownFile[] {
    return [...this.#files.values()];
  }
}
