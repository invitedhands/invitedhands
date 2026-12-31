import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';
import type { World } from './world.ts';

/** The website of the noticeboard. The board and the pages have one address there, and so they do here. */

const PAGES = new URL('../packages/web/', import.meta.url);
const TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
};

export interface Website {
  /** Where a maintainer reads what waits for them, with nothing installed. */
  list(project: string): string;
  close(): void;
}

/** Cloudflare reads this file, sends its lines with each page, and never gives it out. So do we. */
const HEADERS = '_headers';
/** All lines belong to one rule, for every page: `web-list.test.ts` looks after that. */
const pageHeaders = (): [string, string][] =>
  readFileSync(new URL(HEADERS, PAGES), 'utf8')
    .split(/\r?\n/)
    .flatMap((line) => {
      const [, name, value] = /^\s+([\w-]+): (.+)$/.exec(line) ?? [];
      return name && value ? [[name, value] satisfies [string, string]] : [];
    });

export async function openWebsite(world: Pick<World, 'fetch' | 'origin'>): Promise<Website> {
  const files = readdirSync(PAGES).filter((name) => name !== HEADERS);
  const pages = new Map(files.map((name) => [`/${name}`, readFileSync(new URL(name, PAGES))]));
  const headers = pageHeaders();
  const answer = async (path: string): Promise<Response> => {
    if (path.startsWith('/v1/')) return world.fetch(world.origin + path);
    const page = pages.get(path);
    const type = `${TYPES[extname(path)]}; charset=utf-8`;
    return page
      ? new Response(page, { headers: [['content-type', type], ...headers] })
      : new Response('', { status: 404 });
  };
  const server = createServer(async (request, response) => {
    const reads = request.method === 'GET';
    const { status, headers, body } = reads
      ? await answer(request.url ?? '').catch(() => new Response('', { status: 502 }))
      : new Response('', { status: 405 });
    response.writeHead(status, { ...Object.fromEntries(headers), connection: 'close' });
    response.end(body && Buffer.from(await new Response(body).arrayBuffer()));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    list: (project) => `http://127.0.0.1:${port}/list.html#${project}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
