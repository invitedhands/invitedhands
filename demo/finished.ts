import {
  applyFileChange,
  commitMessage,
  commitWords,
  type Evidence,
  EvidenceSchema,
  namedEvidence,
  openAttestation,
  verificationCode,
} from '@invitedhands/protocol';
import type { PullRequest } from './github.ts';
import type { Person } from './person.ts';
import type { World } from './world.ts';

/**
 * A finished change, and the pull request that would come of it. Simulated work never becomes a real one. So this puts
 * together what the program would send, for the stand-in for GitHub.
 */

export interface Finished {
  /** Name of the project. */
  project: string;
  issue: number;
  title: string;
  /** What stands behind "Verification code". */
  code: string;
  evidence: Evidence;
  /** `maintainer` decided to see previews only, so no pull request may be opened. */
  only_preview: boolean;
  pull: PullRequest;
}

/** The changes of this person that others agreed to, by the names that the program gives them. */
export async function readyOf(person: Person): Promise<string[]> {
  const { text } = await person.run('status');
  return [...text.matchAll(/ submit (\S+)/g)].map(([, task]) => task!);
}

export async function finished(person: Person, world: World, task: string): Promise<Finished> {
  const { text } = await person.run('submit', task);
  const title = /^Title: (.*)$/m.exec(text)?.[1];
  const body = text
    .slice(text.indexOf('\nText:\n'), text.indexOf('\nThe complete change:'))
    .split('\n')
    .filter((line) => line.startsWith('  |'))
    .map((line) => line.slice(4))
    .join('\n');
  const code = verificationCode(body);
  if (!title || !code) throw new Error('the text has no title or no verification code');

  const answer = await fetch(`${world.origin}/v1/evidence/${code}`);
  const evidence = EvidenceSchema.parse(await answer.json());
  const own = evidence.attestations.find(({ assigned_role }) => assigned_role === 'implementer')!;
  const statement = await openAttestation(own.envelope, own.public_key);
  const message = commitMessage(
    {
      ...commitWords(evidence.task, statement!.predicate.agent),
      ...{ candidate_digest: code, evidence_digest: namedEvidence(body)[0]! },
    },
    null,
  );
  const project = evidence.task.repository.name;
  const files = { ...world.project(project).files };
  for (const change of evidence.changeset.files) {
    const after = await applyFileChange(change, files[change.path] ?? null);
    if (after === null) delete files[change.path];
    else files[change.path] = after;
  }
  return {
    ...{ project, issue: evidence.task.issue.number, title, code, evidence },
    only_preview: evidence.task.policy.submission.mode === 'preview',
    pull: { project, author: own.owner, title, body, message, files },
  };
}
