import { createTempRoot, type TempRoot } from '../workspace/temp.ts';
import { type Engine, findEngine, newSession, sweepContainers } from './engine.ts';
import { SandboxError } from './errors.ts';
import { ensureImage, type PullOptions, type ReadyImage } from './images.ts';
import { removeTrace, type Trace } from './trace.ts';

/** The container program of this computer, found once, and a record of what we could leave behind there. */
export class EngineUse {
  #ready: Promise<{ engine: Engine; temp: TempRoot }> | null = null;
  /** In the names of all containers and networks that this object starts. */
  readonly session = newSession();
  readonly #note: (trace: Trace) => Promise<void>;
  /** Null until something is started or downloaded. Looking at the list of images does not count. */
  #trace: Trace | null = null;

  constructor(note: (trace: Trace) => Promise<void>) {
    this.#note = note;
  }

  start(): Promise<{ engine: Engine; temp: TempRoot }> {
    this.#ready ??= (async () => {
      const temp = await createTempRoot();
      const found = await findEngine(await temp.directory('engine-config'), this.session);
      if (!found.engine) {
        await temp.dispose();
        throw new SandboxError('unavailable', found.problems.join(' '));
      }
      await sweepContainers(found.engine, Date.now());
      return { engine: found.engine, temp };
    })();
    this.#ready.catch(() => {
      this.#ready = null;
    });
    return this.#ready;
  }

  /** The image, downloaded if it is not here yet. Every use of the engine for a job begins with this. */
  async image(engine: Engine, image: string, options: PullOptions = {}): Promise<ReadyImage> {
    const add = async (...images: string[]): Promise<void> => {
      const before = this.#trace?.images ?? [];
      this.#trace = { session: this.session, images: [...before, ...images], ended: false };
      await this.#note(this.#trace);
    };
    if (!this.#trace) await add();
    return ensureImage(engine, image, { ...options, before_pull: add });
  }

  /** Returns what is still here, or null. The object can be used again afterwards. */
  async close(keep_images: boolean): Promise<Trace | null> {
    const ready = await this.#ready?.catch(() => null);
    const left = this.#trace;
    this.#trace = null;
    this.#ready = null;
    try {
      return ready && left ? await removeTrace(ready.engine, left, keep_images) : left;
    } finally {
      await ready?.temp.dispose();
    }
  }
}
