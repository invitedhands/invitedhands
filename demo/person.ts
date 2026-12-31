import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createSimulatedAdapter, type SimulatedScript } from '../packages/companion/src/adapters/index.ts';
import type { AgentJob, Sandbox } from '../packages/companion/src/contracts.ts';
import { Context, type Deps, main, type RunnerPort } from '../packages/companion/src/index.ts';
import { openPage, type Page } from '../packages/companion/src/page/server.ts';
import { runJob } from '../packages/companion/src/runner/index.ts';
import { type Prompter, Terminal } from '../packages/companion/src/terminal.ts';
import type { World } from './world.ts';

/** One pretend person at one pretend computer. The program they use is the real one, with its own folder and key. */

/** The demo answers for the people. An unexpected question stops it, because nobody has agreed to that. */
const ANSWERS: [question: RegExp, answer: string][] = [
  [/Do this job now\?/, 'yes'],
  [/^ {2}1\. Yes, send it/m, '1'],
  [/^Finish the checks of #\d+ with your own AI\?/m, 'yes'],
];

class Scripted implements Prompter {
  readonly interactive = true;
  readonly #screen: { text: string };
  #seen = 0;
  constructor(screen: { text: string }) {
    this.#screen = screen;
  }
  async line(question: string): Promise<string> {
    const shown = this.#screen.text.slice(this.#seen) + question;
    const answer = ANSWERS.find(([expected]) => expected.test(shown))?.[1];
    if (answer === undefined) throw new Error(`the demo has no answer to: ${question}`);
    this.#screen.text += `${question}${answer}\n`;
    this.#seen = this.#screen.text.length;
    return answer;
  }
  close(): void {}
}

export interface Surroundings {
  /** Folder that is deleted afterwards. Nothing is read from or written to the real home folder. */
  folder: string;
  /** Where the example project of a job is, as a local Git repository. */
  source: (project: string) => string;
  sandbox: Sandbox;
  now: () => number;
  fetch: typeof fetch;
  /** The noticeboard of this world. Without it, everybody here would begin with the real one. */
  board: string;
  /** Whether there are packages at the made-up npm that a program can watch. */
  watch?: boolean;
}

export interface Session {
  who: string;
  args: string[];
  code: number;
  text: string;
}

export class Person {
  readonly login: string;
  readonly #home: string;
  readonly #around: Surroundings;
  /** What this person's agent will do next. */
  agent: (job: AgentJob) => SimulatedScript = () => ({ outcome: 'failed' });

  constructor(login: string, around: Surroundings, computer = login) {
    this.login = login;
    this.#around = around;
    this.#home = join(around.folder, computer);
    mkdirSync(this.#home, { recursive: true });
  }

  async run(...args: string[]): Promise<Session> {
    const screen = { text: '' };
    const out = new Writable({
      write: (chunk, _encoding, done) => {
        screen.text += String(chunk);
        done();
      },
    });
    const code = await main(args, this.#deps(out, new Scripted(screen), this.#home));
    return { who: this.login, args, code, text: screen.text };
  }

  /** Sets the program up and connects this computer. */
  async join(world: World, jobsPerWeek: number): Promise<Session> {
    const answers = ['--role', 'review,write,test', '--assistant', 'simulated', '--minutes-per-job', '15'];
    const consent = ['--allow-network', '--allow-agent-use', '--allow-attribution', '--yes'];
    await this.run('setup', ...answers, '--jobs-per-week', String(jobsPerWeek), ...consent);
    const target = ['--board', world.origin, '--login', this.login];
    const session = await this.run('connect', ...target, '--simulated');
    if (session.code !== 0) throw new Error(`${this.login} could not connect: ${session.text}`);
    return session;
  }

  /** The same as `run` for a real person, who reads and answers in `terminal`. */
  type(args: string[], terminal: Terminal): Promise<number> {
    const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
    return main(args, { ...this.#deps(nowhere, terminal.prompter, this.#home), terminal });
  }

  /** The real page, for somebody who wants to press the buttons. `folder` is where it was started. */
  page(folder = this.#home, idleMs?: number): Promise<Page> {
    return openPage(this.context(folder), idleMs);
  }

  /** The real program without a terminal, as a page or an assistant uses it. */
  context(folder = this.#home): Context {
    const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
    const nobody: Prompter = {
      interactive: false,
      line: async () => {
        throw new Error('there is no terminal');
      },
      close: () => undefined,
    };
    return new Context(this.#deps(nowhere, nobody, folder));
  }

  #deps(out: Writable, prompter: Prompter, cwd: string): Deps {
    const home = this.#home;
    return {
      // Without a path, no program of the real person is found or named.
      env: { HOME: home },
      platform: 'linux',
      cwd,
      home,
      terminal: new Terminal(out, out, prompter),
      stdin: new PassThrough(),
      stdout: out,
      now: this.#around.now,
      fetch: this.#around.fetch,
      watch: this.#around.watch ?? false,
      board: this.#around.board,
      runner: async () => this.#runner(),
      prepareBranch: async () => {
        throw new Error('the demo never uploads a branch');
      },
      gitIdentity: async () => null,
      openBrowser: async () => false,
      onInterrupt: () => () => undefined,
    };
  }

  #runner(): RunnerPort {
    const { sandbox, source } = this.#around;
    return {
      adapters: async () => [createSimulatedAdapter((job) => this.agent(job))],
      sandbox: async () => sandbox,
      profiles: async () => ['node-test', 'docs-only', 'custom'],
      run: (work, options) =>
        runJob(work, {
          ...options,
          log_dir: this.context().paths.logs,
          rehearse_with: pathToFileURL(source(work.task.repository.name)).href,
        }),
      // Shared by everybody in the demo, so that the isolation is checked once and not for every job.
      close: async () => undefined,
    };
  }
}
