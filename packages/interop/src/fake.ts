import type { RepoRef } from '@invitedhands/protocol';
import type { Page, PublicComment, PublicIssue, PublicIssuePort } from './port.ts';

/** In-memory public lists for tests and the demo. Counts requests; talks to nothing. */
export class FakePublicIssues implements PublicIssuePort {
  readonly issues = new Map<string, Page<PublicIssue>>();
  readonly threads = new Map<string, Page<PublicComment>>();
  /** Set to make every call fail, as an outage or rate limit would. */
  outage: string | null = null;
  readonly calls: string[] = [];

  async openIssues(repo: RepoRef): Promise<Page<PublicIssue>> {
    return this.#answer(`issues:${repo.owner}/${repo.name}`, this.issues);
  }

  async comments(repo: RepoRef, issue: number): Promise<Page<PublicComment>> {
    return this.#answer(`comments:${repo.owner}/${repo.name}#${issue}`, this.threads);
  }

  async #answer<T>(key: string, pages: Map<string, Page<T>>): Promise<Page<T>> {
    this.calls.push(key);
    // Yield once, so concurrent callers really overlap as they would on a network.
    await new Promise((resolve) => setImmediate(resolve));
    if (this.outage) throw new Error(this.outage);
    return structuredClone(
      pages.get(key.slice(key.indexOf(':') + 1).toLowerCase()) ?? { items: [], complete: true },
    );
  }
}
