import { UpstreamError } from '@invitedhands/github';
import { type Said, say, sha256 } from '@invitedhands/protocol';
import { LIMITS } from './limits.ts';
import { Memo } from './memo.ts';
import type { StorePort } from './port.ts';

/**
 * A policy file can be written so that reading it takes 0.1 seconds, and half a second for all files of a project. On
 * Cloudflare that ends the request, and the clock stands still while a program computes, so nobody is left to say that
 * it was slow. The texts are therefore noted before they are read, and the note goes away afterwards. A note that stays
 * tells everybody else to keep off.
 */

/** Counts as "cannot be read now" and not as a refusal, because a refusal would cancel work that is under way. */
export class SlowPolicy extends UpstreamError {
  constructor(repo: string) {
    super(`the policy files of ${repo} take too long to read`);
  }
}

export const unreadable = (error: UpstreamError): Said =>
  say(error instanceof SlowPolicy ? 'policy_too_slow' : 'github_unreadable');

type Notes = Pick<StorePort, 'startPolicy' | 'finishPolicy'>;

export class SlowPolicies {
  readonly #notes: Notes;
  readonly #clock: () => number;
  readonly #harmless = new Memo<true>();

  /** `clock` measures computing. On Cloudflare it always shows zero, and the limit there ends the request instead. */
  constructor(notes: Notes, clock: () => number = () => performance.now()) {
    this.#notes = notes;
    this.#clock = clock;
  }

  /**
   * Runs `read`, unless the same texts took too long before. Other texts, such as a correction, are read at once.
   * `issue`: the one that was read just before, which is not to blame for what happens from here on.
   */
  async guard<T>(
    repo: string,
    texts: (string | null | undefined)[],
    read: () => Promise<T>,
    issue: number | null = null,
  ): Promise<T> {
    const size = texts.reduce((sum, text) => sum + (text?.length ?? 0), 0);
    if (size <= LIMITS.harmlessPolicyLength) return read();
    const digest = await sha256(JSON.stringify(texts));
    if (this.#harmless.get(digest)) return read();
    if (!(await this.#notes.startPolicy(digest, repo, issue))) throw new SlowPolicy(repo);
    const started = this.#clock();
    const result = await read();
    if (this.#clock() - started > LIMITS.slowPolicyMs) throw new SlowPolicy(repo);
    await this.#notes.finishPolicy(digest);
    this.#harmless.set(digest, true);
    return result;
  }
}
