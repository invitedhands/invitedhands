import { answer, storePort } from '../src/index.ts';
import { World } from '../test/world.ts';

/** CPU time of requests, split into the part that runs in the Worker and the part that runs in the Durable Object. */

/** Milliseconds, since the start of the program or since an earlier answer of `process.cpuUsage`. */
export const cpu = (since?: NodeJS.CpuUsage): number => {
  const { user, system } = process.cpuUsage(since);
  return (user + system) / 1000;
};

/** Other programs on the computer disturb some of the runs. The median ignores them. */
export const median = (values: number[]): number =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

export class Meter {
  /** For each kind of request, as they are printed. `first`: nothing was warm yet. */
  readonly results: Record<string, { first: string; worker: string; object: string }> = {};
  readonly #warm: number;
  #world!: World;
  #stored = 0;

  /** `warm`: so many requests of each kind do not count. */
  constructor(warm: number) {
    if (!('fromBase64' in Uint8Array)) throw new Error('start this with node --js-base-64');
    this.#warm = warm;
  }

  async start(policy: string): Promise<World> {
    const store = storePort((method, args) => {
      const before = process.cpuUsage();
      const result = answer(this.#world.store, method, args);
      this.#stored += cpu(before);
      return result;
    });
    this.#world = await World.create({ policy, service: { store } });
    return this.#world;
  }

  async measure(name: string, requests: Request[]): Promise<Record<string, unknown>[]> {
    const answers: Record<string, unknown>[] = [];
    let first = 0;
    const worker: number[] = [];
    const object: number[] = [];
    for (const [i, request] of requests.entries()) {
      this.#stored = 0;
      const before = process.cpuUsage();
      const response = await this.#world.handle(request);
      const text = await response.text();
      const used = cpu(before);
      if (response.status !== 200) throw new Error(`${name}: ${response.status} ${text}`);
      if (i === 0) first = used;
      if (i >= this.#warm) {
        worker.push(used - this.#stored);
        object.push(this.#stored);
      }
      answers.push(JSON.parse(text));
    }
    this.results[name] = {
      first: first.toFixed(1),
      worker: median(worker).toFixed(1),
      object: median(object).toFixed(1),
    };
    return answers;
  }
}
