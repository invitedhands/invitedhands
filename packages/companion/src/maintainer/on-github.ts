import type { RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import type { OnGitHub } from '../draft/index.ts';
import { readPublic, repoPath, Unanswered } from '../github-public.ts';

/** What GitHub tells everybody about a project. Nobody has to sign in, and nothing about the person is sent. */
export interface PublicFacts extends OnGitHub {
  /** The account behind the project is one of an organisation. Null when it could not be asked. */
  organisation: boolean | null;
}

const AccountSchema = z.object({ owner: z.object({ type: z.string() }) });
const ReportsSchema = z.object({ enabled: z.boolean() });
const ReleasesSchema = z.array(z.object({ published_at: z.string().nullish() }));

/** Null for every kind of failure: these facts only save a person a look, so nothing may end because of them. */
async function look<T>(fetcher: typeof fetch, repo: RepoRef, path: string, schema: z.ZodType<T>) {
  try {
    return await readPublic(fetcher, `${repoPath(repo)}${path}`, schema);
  } catch (error) {
    if (error instanceof Unanswered) return null;
    throw error;
  }
}

export async function privateReportsOpen(fetcher: typeof fetch, repo: RepoRef): Promise<boolean | null> {
  return (await look(fetcher, repo, '/private-vulnerability-reporting', ReportsSchema))?.data.enabled ?? null;
}

/** With one release on each page, the number of the last page is the number of releases. */
async function releasesOf(fetcher: typeof fetch, repo: RepoRef): Promise<PublicFacts['releases']> {
  const answer = await look(fetcher, repo, '/releases?per_page=1', ReleasesSchema);
  if (!answer) return null;
  const last = /^\d{4}-\d{2}-\d{2}/.exec(answer.data[0]?.published_at ?? '')?.[0] ?? null;
  return { count: answer.last ?? answer.data.length, last };
}

export async function publicFacts(fetcher: typeof fetch, repo: RepoRef): Promise<PublicFacts> {
  const [account, private_reports, releases] = await Promise.all([
    look(fetcher, repo, '', AccountSchema),
    privateReportsOpen(fetcher, repo),
    releasesOf(fetcher, repo),
  ]);
  return { organisation: account && account.data.owner.type === 'Organization', private_reports, releases };
}
