/** A bounded memory of things that are cheap to learn again. */
export class Memo<T> {
  readonly #max: number;
  #entries = new Map<string, T>();

  constructor(max = 5000) {
    this.#max = max;
  }

  get(key: string): T | undefined {
    return this.#entries.get(key);
  }

  set(key: string, value: T): void {
    if (this.#entries.size >= this.#max) this.#entries.clear();
    this.#entries.set(key, value);
  }
}
