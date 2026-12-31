import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { POLICY_PATH, type SentenceCode } from '@invitedhands/protocol';
import type { Deps } from '../../src/context.ts';
import { FakeIssues } from './fake-issues.ts';
import { type Answer, environment, Person, type PersonOptions, put, type Session } from './helpers.ts';
import { SETUP } from './plan-example.ts';
import type { Reader } from './queue-project.ts';
import type { SignedPlan } from './signed-plan.ts';

/** A maintainer in the folder of their project, a made-up GitHub and a made-up board. */

/** The only thing that is asked at GitHub before the person decides: whether issue #40 is there. It needs no login. */
export const LOOK = [
  { url: 'https://api.github.com/repos/acme/queue/issues/40', authorization: null, redirect: 'error' },
];

export const BOARD = 'https://board.example';

export class SplitProject {
  readonly github = new FakeIssues();
  readonly person: Person;
  readonly repo: string;
  readonly file: string;
  /** Addresses that the program opened in the browser. */
  readonly opened: string[] = [];
  /** What volunteers have. `null`: nobody asked them. */
  plan: SignedPlan | 'waiting' | null = null;
  /** What the service says when volunteers were asked and there is nothing to show. */
  gone: SentenceCode | null = null;
  readonly listed: string[] = [];
  readonly over: Partial<Deps>;

  constructor(t: TestContext, { reader, ...options }: PersonOptions & { reader?: Reader } = {}) {
    const { github } = this;
    this.person = new Person(t, 'mona', {
      fetch: (input, init) =>
        String(input).startsWith(BOARD) ? this.#board(input) : github.fetch(input, init),
      now: () => github.now,
      runner: { adapters: async () => (reader ? [reader.adapter] : []) },
      ...options,
    });
    this.repo = path.join(this.person.home, 'queue');
    this.file = path.join(this.repo, POLICY_PATH);
    put(this.file, SETUP, 0o644);
    put(path.join(this.repo, 'queue.go'), 'package queue\n', 0o644);
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: this.repo, env: environment(this.person.home) });
    git('init', '--quiet');
    git('remote', 'add', 'origin', 'https://github.com/acme/queue.git');
    git('add', '--all');
    this.over = {
      cwd: this.repo,
      sleep: github.sleep,
      openBrowser: async (url) => this.opened.push(url) > 0,
    };
  }

  readonly #board = async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
    const { pathname } = new URL(String(input));
    if (pathname === '/v1/info')
      return Response.json({
        ...{ protocol: 1, accepting_work: true, releases_enabled: true, simulated: false },
        board_key: (this.plan as SignedPlan).key.publicKey,
        approved_recipes: [],
      });
    if (pathname === '/v1/repositories') return Response.json({ repositories: [] });
    this.listed.push(pathname);
    if (this.gone !== null)
      return Response.json({ error: { code: 'gone', says: this.gone } }, { status: 410 });
    if (this.plan === null)
      return Response.json({ error: { code: 'not_found', says: 'plan_not_wanted' } }, { status: 404 });
    return Response.json(this.plan === 'waiting' ? { state: 'waiting', evidence: null } : this.plan.answer);
  };

  run(args: string[], answers: Answer[] = [], over: Partial<Deps> = {}): Promise<Session> {
    return this.person.run(args, answers, true, { ...this.over, ...over });
  }
}
