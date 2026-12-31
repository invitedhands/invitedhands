import { DurableObject } from 'cloudflare:workers';
import { GraphqlGitHub, PublicLists } from '@invitedhands/github';
import { importKey, say } from '@invitedhands/protocol';
import { inPlace, PlaceRefused, publicRecord, requireOrigin, type Settings, settingsFrom } from './config.ts';
import { BoardDatabase } from './database.ts';
import { type DurableStorage, durableDriver, type ObjectState } from './driver.ts';
import { createHandler, type LogEntry } from './http.ts';
import { LOOK_AROUND } from './limits.ts';
import type { Past } from './older-state.ts';
import { OWN_VERSIONS } from './own-versions.ts';
import { type StoreAnswer, storePort } from './port.ts';
import { BoardService, type ServiceOptions } from './service.ts';

/** Cloudflare entry point: a stateless Worker in front of one SQLite Durable Object. */

interface Databases {
  idFromName(name: string): { jurisdiction?: string };
  get(
    id: unknown,
  ): { call(method: string, args: unknown[]): Promise<StoreAnswer> } & Pick<
    Past,
    'close' | 'choose' | 'restart'
  >;
  jurisdiction(name: string): Databases;
}

export interface Env extends Settings {
  BOARD: Databases;
  BOARD_ORIGIN: string;
  /** `eu`, `us` or `anywhere`. Left out, the European Union. */
  BOARD_DATA_IN?: string;
  BOARD_PUBLIC_KEY: string;
  // Secrets, like GITHUB_WEBHOOK_SECRET. Set them with `wrangler secret put`, never in the configuration file.
  BOARD_PRIVATE_KEY: string;
  GITHUB_TOKEN: string;
}

/** Holds all state. It never calls GitHub: a pending request would keep it awake, and it is billed for that. */
export class BoardObject extends DurableObject<Env> {
  readonly #database: BoardDatabase;

  /** The platform passes two arguments. Tests pass a third to count what is written, and to have older states. */
  constructor(ctx: ObjectState, env: Env, storage: DurableStorage = ctx.storage) {
    super(ctx, env);
    // One for trying can never open a pull request anyway, so nobody has to switch them on there.
    const releases = env.BOARD_SIMULATED === 'true';
    this.#database = new BoardDatabase(durableDriver(storage), storage, { releases });
  }

  call(method: string, args: unknown[]): StoreAnswer {
    return this.#database.call(method, args);
  }

  close(mark: string): ReturnType<BoardDatabase['close']> {
    return this.#database.close(mark);
  }

  choose(mark: string, to: number | string): ReturnType<BoardDatabase['choose']> {
    return this.#database.choose(mark, to);
  }

  restart(): void {
    this.ctx.abort('the database goes back');
  }
}

/** Only failures are logged. Requests are counted by the platform anyway. */
const log = (entry: LogEntry): void => {
  if (entry.status >= 500) console.error(JSON.stringify(entry));
};

/** `github` is called once per process, so that everything read from public lists is shared. */
export function createWorker(
  github: (env: Env) => Pick<ServiceOptions, 'reader' | 'lists' | 'versions' | 'record'>,
) {
  let ready: Promise<{
    service: BoardService;
    handle: (request: Request) => Promise<Response>;
  }> | null = null;

  const start = async (env: Env) => {
    for (const name of ['BOARD_PUBLIC_KEY', 'BOARD_PRIVATE_KEY', 'GITHUB_TOKEN'] as const)
      if (!env[name]) throw new Error(`${name} is not set`);
    const key = await importKey({
      publicKey: env.BOARD_PUBLIC_KEY,
      privateKey: env.BOARD_PRIVATE_KEY,
    });
    const origin = requireOrigin(env.BOARD_ORIGIN);
    const databases = () => inPlace(env.BOARD, origin, env.BOARD_DATA_IN);
    // A stub is bound to the request that made it, so each call gets a new one.
    const database = (name: 'board' | 'beside') => {
      const all = databases();
      return all.get(all.idFromName(name));
    };
    const service = new BoardService({
      config: {
        ...(await settingsFrom(env, ['BOARD_PUBLIC_KEY', 'BOARD_PRIVATE_KEY', 'BOARD_DATA_IN'])),
        origin,
        key,
        data_in: databases().idFromName('board').jurisdiction ?? null,
      },
      store: storePort((method, args) => database('board').call(method, args)),
      past: {
        beside: storePort((method, args) => database('beside').call(method, args)),
        close: (mark) => database('board').close(mark),
        choose: (mark, to) => database('board').choose(mark, to),
        // It ends without an answer, and that is the sign that it worked.
        restart: () =>
          database('board')
            .restart()
            .catch(() => {}),
      },
      ...github(env),
      onError: (where, error) =>
        console.error(JSON.stringify({ where, error: error instanceof Error ? error.name : 'unknown' })),
    });
    const handle = createHandler(service, {
      clientAddress: (request) => request.headers.get('cf-connecting-ip'),
      log,
    });
    return { service, handle };
  };
  const prepared = (env: Env) => {
    ready ??= start(env).catch((error: unknown) => {
      ready = null;
      throw error;
    });
    return ready;
  };

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      let handle: (request: Request) => Promise<Response>;
      try {
        ({ handle } = await prepared(env));
      } catch (error) {
        // Almost always a missing or malformed key. The operator sees which in the log, the client does not.
        console.error(JSON.stringify({ where: 'configuration', error: String(error) }));
        const text =
          error instanceof PlaceRefused ? PlaceRefused.ANSWER : 'This board is not configured correctly yet.';
        return Response.json(
          { error: { code: 'paused', ...say('service_failed'), message: text } },
          { status: 503 },
        );
      }
      return handle(request);
    },
    async scheduled(event: { cron: string }, env: Env): Promise<void> {
      const { service } = await prepared(env);
      await (event.cron === LOOK_AROUND ? service.lookAround() : service.maintain());
    },
  };
}

export default createWorker((env) => {
  const token = () => env.GITHUB_TOKEN;
  return {
    reader: new GraphqlGitHub({ token }),
    lists: new PublicLists({ token }),
    versions: OWN_VERSIONS,
    record: publicRecord(env.BOARD_RECORD_REPOSITORY ?? ''),
  };
});
