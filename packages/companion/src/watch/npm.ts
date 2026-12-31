import {
  LIST_ADDRESS,
  type Listed,
  type NpmPackage,
  readListed,
  readNpmPackage,
} from '@invitedhands/interop/watch';
import { parseJson } from '../http.ts';
import { Service } from './service.ts';

/** The answer about `next` had 32 megabytes in December 2026, and there are few larger ones. */
const LIMITS = { timeoutMs: 60_000, maxBytes: 96 * 1024 * 1024 };
const LONGEST_MARK = 200;
/** Packages in one question to the list. */
const AT_ONCE = 100;

interface Fresh {
  found: NpmPackage;
  /** With it, npm can answer "nothing changed", which costs nobody anything. */
  etag: string | null;
}

/** What npm tells everybody. No package is ever downloaded. */
export class Npm {
  readonly #registry: Service;

  constructor(fetcher: typeof fetch) {
    this.#registry = new Service(new URL(LIST_ADDRESS).origin, fetcher, LIMITS);
  }

  get letters(): number {
    return this.#registry.letters;
  }

  again(): void {
    this.#registry.again();
  }

  /** `same`: nothing changed since that mark. `gone`: npm has no such package. Null: no answer. */
  async package(name: string, etag: string | null = null): Promise<Fresh | 'same' | 'gone' | null> {
    const answer = await this.#registry.ask(`/${name.replace('/', '%2F')}`, { etag });
    if (!answer || answer === 'unreadable') return null;
    if (answer.status === 404) return 'gone';
    if (answer.status === 304) return etag ? 'same' : null;
    const found = readNpmPackage(name, json(answer.text));
    const mark = answer.headers.get('etag');
    return found && { found, etag: mark && mark.length <= LONGEST_MARK ? mark : null };
  }

  /** Which of these versions are on GitHub's list. A package is missing here when there was no answer about it. */
  async listed(versions: ReadonlyMap<string, readonly string[]>): Promise<Map<string, Listed>> {
    const answers = new Map<string, Listed>();
    const all = [...versions].filter(([, asked]) => asked.length > 0);
    for (let start = 0; start < all.length; start += AT_ONCE) {
      const some = all.slice(start, start + AT_ONCE);
      const answer = await this.#registry.ask(new URL(LIST_ADDRESS).pathname, {
        body: Object.fromEntries(some),
      });
      const found = answer && answer !== 'unreadable' && answer.status === 200 ? json(answer.text) : null;
      if (typeof found !== 'object' || found === null) continue;
      for (const [name, asked] of some) answers.set(name, readListed(name, asked, found));
    }
    return answers;
  }
}

function json(text: string): unknown {
  try {
    return parseJson(text);
  } catch {
    return null;
  }
}
