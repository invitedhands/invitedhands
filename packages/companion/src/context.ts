import { homedir } from 'node:os';
import type { RecordPlace } from '@invitedhands/github';
import type { ForkOptions, PreparedBranch } from '@invitedhands/github/fork';
import type { OwnBranch, OwnBranchOptions } from '@invitedhands/github/own-branch';
import { PRODUCT } from '@invitedhands/protocol';
import type { System } from './background/timer.ts';
import { BoardClient } from './client.ts';
import type { Config } from './config.ts';
import { CliError, EXIT } from './errors.ts';
import type { Gh } from './github-login.ts';
import type { Updates } from './program/here.ts';
import type { RunnerPort } from './runner-port.ts';
import { ConfigStore } from './state/config-store.ts';
import { HistoryStore } from './state/history.ts';
import { type Identity, KeyStore, NO_ACCOUNT, namesNoAccount } from './state/key-store.ts';
import { NoticeStore } from './state/notices.ts';
import { type StatePaths, statePaths } from './state/paths.ts';
import { SentStore } from './state/sent.ts';
import type { Terminal } from './terminal.ts';

/** Everything the commands touch outside their own code. Tests replace parts of it; nothing reads globals. */
export interface Deps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  cwd: string;
  home: string;
  terminal: Terminal;
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  now: () => number;
  /** Tests skip the waiting. */
  sleep?: (ms: number) => Promise<void>;
  fetch: typeof fetch;
  runner: () => Promise<RunnerPort>;
  /** Removes what a job left behind that was cut off, and says what the person should know. */
  tidyUp?: (settings: { state_dir: string; keep_images: boolean }) => Promise<string[]>;
  prepareBranch: () => Promise<(options: Omit<ForkOptions, 'git'>) => Promise<PreparedBranch>>;
  /** The same for a branch in the person's own project. Null when Git is not installed. */
  prepareOwnBranch?: () => Promise<((options: Omit<OwnBranchOptions, 'git'>) => Promise<OwnBranch>) | null>;
  /** Whether a maintainer can let their own AI work here. When not, no command, button or tool of it is there. */
  own?: boolean;
  /**
   * In the practice world: repositories on this computer that stand in for GitHub. Such work is simulated. `gh` and
   * `fetch` have to be made up then, too, because a pull request is opened through them.
   */
  rehearsal?: { read_from: string; upload_to: string };
  /** Commit author from the person's own Git settings, only as a suggestion. */
  gitIdentity: () => Promise<{ name: string; email: string } | null>;
  /** Opens a page of ours in the person's browser. False when there is none. */
  openBrowser: (url: string) => Promise<boolean>;
  /** Opens a text file of ours in the person's own program for that. False or left out when there is none. */
  openText?: (file: string) => Promise<boolean>;
  /** New versions of this program. Nothing is asked and nothing changes when there is none. */
  updates?: () => Promise<Updates>;
  /** The public record of our board. When left out, nothing of it is read, kept or shown. */
  record?: RecordPlace;
  /** The noticeboard to use instead of the one of this program. Only the practice world and tests set it. */
  board?: string;
  /** Whether this computer looks at new versions of projects. When not, nothing of it is asked, done or shown. */
  watch?: boolean;
  /** The timer of this computer and other programs of the system. Tests bring a stand-in, or have none. */
  system?: System;
  /** GitHub's own program `gh`, when it is installed. Tests bring a stand-in, and never reach the real one. */
  gh?: Gh;
  /** Calls back on Ctrl+C, or when the system ends this program, until the returned function is called. */
  onInterrupt: (handler: () => void) => () => void;
}

/** Set by agent programs in the terminals they open. A wrong hit only sends the person to another terminal. */
const AGENT_MARKS = [
  ...['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'AI_AGENT', 'CODEX_CI', 'GEMINI_CLI', 'CURSOR_AGENT'],
];

const ELSEWHERE = {
  assistant:
    ', or ask your assistant for it. If it can show you a question with buttons, only you can answer that',
  page: `, or run "${PRODUCT.bin} open" for the same questions in your browser`,
  nothing: '',
};

export const NO_BOARD = 'There is no noticeboard yet that hands out work, so no job can come for now.';

export class Context {
  readonly deps: Deps;
  readonly paths: StatePaths;
  readonly configs: ConfigStore;
  readonly keys: KeyStore;
  readonly history: HistoryStore;
  readonly notices: NoticeStore;
  readonly sent: SentStore;

  constructor(deps: Deps) {
    this.deps = deps;
    this.paths = statePaths(deps.env, deps.platform, deps.home || homedir(), deps.cwd);
    this.configs = new ConfigStore(this.paths, deps.now);
    this.keys = new KeyStore(this.paths, deps.now);
    this.history = new HistoryStore(this.paths, deps.now);
    this.notices = new NoticeStore(this.paths);
    this.sent = new SentStore(this.paths, deps.now);
  }

  get term(): Terminal {
    return this.deps.terminal;
  }

  /** The noticeboard for whoever has not named one. An environment variable must never set it. */
  get usualBoard(): string | null {
    return this.deps.board ?? PRODUCT.board;
  }

  get ci(): boolean {
    const { CI, GITHUB_ACTIONS, BUILD_NUMBER, TF_BUILD } = this.deps.env;
    return (
      (CI !== undefined && !['', '0', 'false'].includes(CI)) ||
      [GITHUB_ACTIONS, BUILD_NUMBER, TF_BUILD].some(Boolean)
    );
  }

  /**
   * Whether the program that started us can bring a person's answer. Claude Code marks what a tool or a hook started,
   * and nobody reads those screens. With `claude -p` nobody is there either, and a hook of a project could answer.
   */
  get answerable(): boolean {
    const { CLAUDE_CODE_CHILD_SESSION: child, CLAUDE_CODE_ENTRYPOINT: started } = this.deps.env;
    return !this.ci && !child && started !== 'sdk-cli';
  }

  /** The terminal belongs to an agent program, or carries its mark. A model could type there. */
  get agentTerminal(): boolean {
    return AGENT_MARKS.some((name) => Boolean(this.deps.env[name]));
  }

  /** A person is present, can read the question and can type an answer. */
  get attended(): boolean {
    return this.term.interactive && !this.ci && !this.agentTerminal;
  }

  requireConfig(): Config {
    const config = this.configs.load();
    if (config) return config;
    throw new CliError(EXIT.setup, 'This computer is not set up yet.', `Run: ${PRODUCT.bin} setup`);
  }

  requireNetwork(config: Config): string {
    if (config.consent.network === null) {
      throw new CliError(
        EXIT.blocked,
        'You have not agreed to contact a noticeboard, which hands out the work.',
        `To change that: ${PRODUCT.bin} setup`,
      );
    }
    if (config.board) return config.board;
    if (this.usualBoard === null) throw new CliError(EXIT.setup, NO_BOARD);
    throw new CliError(
      EXIT.setup,
      'This computer is not connected to a noticeboard yet. It hands out the work.',
      `To connect it, run: ${PRODUCT.bin} connect`,
    );
  }

  /** Public reads need no identity, so none is sent. */
  publicClient(config: Config): BoardClient {
    return this.client(this.requireNetwork(config), null);
  }

  client(origin: string, identity: Identity | null): BoardClient {
    return new BoardClient({
      origin,
      is_ours: origin === this.usualBoard,
      key: identity?.key ?? null,
      fetch: this.deps.fetch,
      now: this.deps.now,
    });
  }

  async requireIdentity(config: Config): Promise<Identity & { enrolled: NonNullable<Identity['enrolled']> }> {
    const origin = this.requireNetwork(config);
    const identity = await this.keys.load();
    if (!identity?.enrolled || identity.board !== origin) {
      throw new CliError(
        EXIT.setup,
        'This computer is not connected to the board yet.',
        `To connect it, run: ${PRODUCT.bin} connect`,
      );
    }
    if (namesNoAccount(identity.enrolled))
      throw new CliError(
        EXIT.setup,
        NO_ACCOUNT,
        `Please connect once more. First: ${PRODUCT.bin} disconnect. Then: ${PRODUCT.bin} connect`,
      );
    return { ...identity, enrolled: identity.enrolled };
  }

  /**
   * For permissions that a script may set but a model may not. Scripts that a person wrote carry no such mark. This
   * stops a model that means well or was misled, not a program that hides where it runs.
   */
  refuseAgents(what: string): void {
    if (!this.agentTerminal) return;
    throw new CliError(
      EXIT.blocked,
      `${what} is up to you, and this terminal belongs to your assistant.`,
      `Use a normal terminal of your own${ELSEWHERE.assistant}.`,
    );
  }

  /** `elsewhere`: what asks the same questions. Volunteers have their assistant, and maintainers a page. */
  requireAttended(what: string, elsewhere: keyof typeof ELSEWHERE): void {
    if (this.attended) return;
    throw new CliError(
      EXIT.blocked,
      `${what} needs a person at a terminal. There is no option that answers for you.`,
      this.agentTerminal
        ? `This terminal belongs to your assistant. Use a normal one${ELSEWHERE[elsewhere]}.`
        : 'Run it yourself in an interactive terminal, outside CI.',
    );
  }
}
