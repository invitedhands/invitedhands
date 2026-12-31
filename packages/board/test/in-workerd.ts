import { unstable_startWorker as startWorker } from 'wrangler';

/** The program that `workerd.ts` starts. `wrangler dev` does the same, but has no way to close the way out. */

export interface InWorkerd {
  port: number;
  /** The folder with the database. */
  state: string;
  vars: Record<string, string>;
  /** The answer to everything that the Worker asks of the world. */
  closed: string;
}

const { port, state, vars, closed } = JSON.parse(process.env.IN_WORKERD!) as InWorkerd;
const worker = await startWorker({
  config: 'wrangler.jsonc',
  entrypoint: 'test/fixtures/worker.ts',
  bindings: Object.fromEntries(
    Object.entries(vars).map(([name, value]) => [name, { type: 'plain_text', value }] as const),
  ),
  dev: {
    server: { hostname: '127.0.0.1', port },
    persist: state,
    remote: false,
    inspector: false,
    watch: false,
    logLevel: 'warn',
    outboundService: () => new Response(closed, { status: 403 }),
  },
});
await worker.ready;
