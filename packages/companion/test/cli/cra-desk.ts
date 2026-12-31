import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { Context } from '../../src/context.ts';
import { openPage } from '../../src/page/server.ts';
import { mit } from '../licence-text.ts';
import { Browser } from './browser.ts';
import { type Answer, environment, NOW, put } from './helpers.ts';
import { type Queue, queueProject } from './queue-project.ts';
import { board, ORIGIN } from './result-list.ts';

/** A desk for the help with the Cyber Resilience Act. GitHub is a stand-in, and nothing is posted. */

export interface Facts {
  type: string;
  /** Null: GitHub does not say it. */
  reports: boolean | null;
  releases: number;
  down: boolean;
  /** Null: the project has none. */
  licence: string | null;
}
export interface Desk extends Queue {
  github: Facts;
  asked: { url: string; headers: Headers }[];
  opened: string[];
  clock: { now: number };
}
/** The day on which almost all of the law applies. */
export const STARTS = Date.parse('2027-12-11T00:00:00Z');
export const PROJECT = 'https://github.com/acme/queue';
export const FORM = `${PROJECT}/security/advisories/new`;
export const ASKED = ['', '/private-vulnerability-reporting', '/releases?per_page=1'];

/** A maintainer with a checkout of acme/queue. */
export function desk(t: TestContext, over: Partial<Facts> = {}, remote = true): Desk {
  const github = { ...{ type: 'User', reports: false, releases: 0, down: false, licence: mit() }, ...over };
  const asked: Desk['asked'] = [];
  const opened: string[] = [];
  const clock = { now: NOW };
  const list = board([[]]);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(ORIGIN)) return list.fetch(input, init);
    asked.push({ url, headers: new Headers(init?.headers) });
    if (github.down) throw new TypeError('fetch failed');
    const answer = (data: unknown, headers = {}) => Response.json(data, { headers });
    const what = url.replace('https://api.github.com/repos/acme/queue', '');
    if (what === '') return answer({ owner: { type: github.type, login: 'acme' }, private: false });
    if (what === ASKED[1])
      return github.reports === null
        ? new Response('{}', { status: 404 })
        : answer({ enabled: github.reports });
    assert.equal(what, ASKED[2]);
    if (github.releases === 0) return answer([]);
    const last = `<https://api.github.com/repositories/1/releases?per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/releases?per_page=1&page=${github.releases}>; rel="last"`;
    return answer(
      [{ published_at: '2026-12-03T10:00:00Z' }],
      github.releases > 1 ? { link: last } : undefined,
    );
  };
  const openBrowser = async (url: string) => opened.push(url) > 0;
  const queue = queueProject(t, { fetch, now: () => clock.now, deps: { openBrowser } });
  if (github.licence !== null) put(path.join(queue.repo, 'LICENSE'), github.licence, 0o644);
  if (remote)
    execFileSync('git', ['remote', 'add', 'origin', `${PROJECT}.git`], {
      cwd: queue.repo,
      env: environment(queue.person.home),
    });
  return { ...queue, github, asked, opened, clock };
}

export async function page(t: TestContext, it: Desk, view = 'cra'): Promise<Browser> {
  const opened = await openPage(new Context({ ...it.person.deps(), cwd: it.repo }));
  t.after(() => opened.close());
  const browser = await Browser.open(opened.freshLink());
  await browser.get(`${browser.base}${view}`);
  return browser;
}
export const read = (it: Desk, name: string): string => readFileSync(path.join(it.repo, name), 'utf8');
export const files = (it: Desk): string[] => readdirSync(it.repo, { recursive: true }).map(String).toSorted();

export const run = (it: Desk, args: string[], script: Answer[] = []) =>
  it.person.run(args, script, true, { cwd: it.repo });
/** What somebody chooses on the first screen. */
export const answers = (pays: string, who?: string) => ({ pays, ...(who ? { who } : {}) });
