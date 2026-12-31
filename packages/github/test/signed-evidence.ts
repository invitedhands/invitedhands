import assert from 'node:assert/strict';
import {
  type AccountProof,
  buildFileChange,
  type Changeset,
  candidateDigest,
  commitMessage,
  commitWords,
  type DeviceKey,
  EnvelopeSchema,
  type Evidence,
  evidenceDigest,
  generateKey,
  openAttestation,
  POLICY_PATH,
  type Predicate,
  parsePolicy,
  type RecordRef,
  type Role,
  signAttestation,
  signCertificate,
  signCheckReport,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  taskDigest,
  URI,
} from '@invitedhands/protocol';
import { proofText } from '../src/index.ts';

/** Evidence with real keys and signatures, and the pages at GitHub that show whose they are. All of it is made up. */

export const BOARD = 'https://verify.example';
export const BASE = 'a'.repeat(40);
export const HEAD = 'c'.repeat(40);
export const DECIDED = Date.UTC(2026, 11, 28, 12);
export const RECIPE = `sha256:${'5'.repeat(64)}`;

export const CHANGE: Changeset = {
  schema: URI.candidate,
  baseline_commit: BASE,
  files: [
    (await buildFileChange('docs/a.md', 'one\n', 'two\n'))!,
    (await buildFileChange('docs/b.md', null, 'new\n'))!,
  ],
};

export interface Signer {
  login: string;
  key: DeviceKey;
  proof: AccountProof;
}
const people = new Map<string, Promise<Signer>>();
const everybody: Signer[] = [];
/** The same name is always the same account with the same computer, also when two are asked for at once. */
export function signer(login: string): Promise<Signer> {
  const known = people.get(login);
  if (known) return known;
  const made = newSigner(login, people.size + 1);
  people.set(login, made);
  return made;
}
async function newSigner(login: string, number: number): Promise<Signer> {
  const made: Signer = {
    login,
    key: (await generateKey()).key,
    proof: {
      account: 100 + number,
      gist: number.toString(16).padStart(32, '0'),
      version: number.toString(16).padStart(40, 'e'),
    },
  };
  everybody.push(made);
  return made;
}

export interface Seat {
  by: Signer;
  role: Role;
  /** What the evidence of the board says, where it differs. */
  says?: Partial<Evidence['attestations'][number]>;
  /** What was signed, where it differs. */
  signed?: Partial<Predicate>;
}
export async function team(...reviewers: string[]): Promise<Seat[]> {
  const roles: Role[] = ['correctness', 'security', 'correctness', 'security'];
  const seats = reviewers.map(async (login, index) => ({ by: await signer(login), role: roles[index]! }));
  return [{ by: await signer('dana'), role: 'implementer' }, ...(await Promise.all(seats))];
}

/** For a project with tests, and somebody who ran them on this change. */
export const WITH_TESTS = 'quality: {test_profile: node-test}\n';
export async function tester(login = 'tim'): Promise<Seat> {
  const suite = {
    ...{ exit_code: 0, timed_out: false, passed: 3, failed: 0, skipped: 0, failed_tests: [] },
    output_digest: RECIPE,
  };
  const test_run: Predicate['test_run'] = {
    ...{ profile: 'node-test', baseline: suite, tests_only: null, candidate: suite, tool_versions: {} },
    sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: null },
  };
  return { by: await signer(login), role: 'test_run', signed: { test_run } };
}

/** The file with the rules of the made-up project. */
export const rulesFile = (rules = ''): string =>
  `version: 1\nenabled: true\ntasks: {types: [documentation]}\n${rules}`;
/** What GitHub answers for a file, by its name or by its blob. */
export const filePage = (text: string): object => ({
  encoding: 'base64',
  // GitHub breaks the lines.
  content: Buffer.from(text).toString('base64').replace(/.{60}/g, '$&\n'),
});

export async function taskFor(over: Partial<TaskEnvelope> = {}, rules = ''): Promise<TaskEnvelope> {
  const parsed = await parsePolicy(rulesFile(rules));
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return TaskEnvelopeSchema.parse({
    ...{ schema: URI.task, epoch: 1, repository: { host: 'github.com', owner: 'org', name: 'project' } },
    origin: {
      ...{ source: 'ai-contributions', adapter_version: '1', external_id: null, external_url: null },
      authorization: {
        ...{ kind: 'policy_file', reference: '.github/ai-contributions.yml', digest: parsed.digest },
      },
    },
    issue: { number: 7, content_digest: RECIPE },
    baseline: { branch: 'main', commit: BASE },
    ...{ policy: parsed.policy, policy_digest: parsed.digest, type: 'documentation' },
    ...{ acceptance_criteria: [], untrusted: { title: 't', body: 'b' } },
    ...over,
  });
}

export interface Made {
  seats?: Seat[];
  task?: TaskEnvelope;
  changeset?: Changeset;
  over?: Partial<Omit<Evidence, 'certificate'>>;
  gate?: Partial<Evidence['gate']>;
}
type Bundle = Omit<Evidence, 'certificate'>;

export async function bundleOf({ seats, task, changeset = CHANGE, over, gate }: Made = {}): Promise<Bundle> {
  const about = task ?? (await taskFor());
  const [task_digest, candidate_digest] = [await taskDigest(about), await candidateDigest(changeset)];
  const attestations = (seats ?? (await team('ann', 'bob'))).map(
    async ({ by, role, says, signed }, index) => {
      const predicate: Predicate = {
        ...{ role, mode: 'live', performed_by: 'agent', task_digest, policy_digest: about.policy_digest },
        ...{ baseline_commit: BASE, recipe_digest: RECIPE, lease_id: `lease-${index}`, verdict: 'pass' },
        ...{ test_run: null, issue_reproduced: 'not_applicable', findings: [], summary: 'Fine.' },
        agent: {
          ...{ adapter: 'test', adapter_version: '1', provider: 'none', model: 'fixture' },
          model_confidence: 'self_reported',
        },
        ...{ started_at: DECIDED - 2000, finished_at: DECIDED - 1000, account: by.proof.account },
        ...signed,
      };
      return {
        envelope: EnvelopeSchema.parse(await signAttestation(by.key, candidate_digest, predicate)),
        ...{ public_key: by.key.publicKey, owner: by.login, standing: 'verified' as const, proof: by.proof },
        assigned_role: role,
        ...says,
      };
    },
  );
  return {
    schema: 'urn:invitedhands:evidence:v1',
    ...{ task: about, task_digest, candidate_digest, changeset },
    gate: { decision: 'qualified', simulated: false, checks: [], residual_findings: [], ...gate },
    attestations: await Promise.all(attestations),
    ...{ freshness: [], decided_at: DECIDED },
    ...over,
  };
}

/** What our own program writes into the commit for this evidence. */
export async function messageFor(
  evidence: Evidence,
  signer: { name: string; email: string } | null = null,
  record?: RecordRef,
): Promise<string> {
  const own = evidence.attestations.find(({ assigned_role }) => assigned_role === 'implementer');
  const statement = own && (await openAttestation(own.envelope, own.public_key));
  assert.ok(statement, 'evidence needs a statement by the author');
  const { opened_by, submitter_login } = JSON.parse(
    Buffer.from(evidence.certificate.payload, 'base64').toString(),
  );
  const facts = {
    ...(opened_by ? { written_by: submitter_login } : {}),
    candidate_digest: evidence.candidate_digest,
    evidence_digest: await evidenceDigest(evidence),
    ...(record ? { record } : {}),
  };
  return commitMessage({ ...commitWords(evidence.task, statement.predicate.agent), ...facts }, signer);
}

/** What the board would send for a change, with whatever the board wants to sign. */
export async function certified(
  key: DeviceKey,
  bundle: Bundle,
  over: Partial<Parameters<typeof signCertificate>[1]> = {},
): Promise<Evidence> {
  const { task, changeset } = bundle;
  const certificate = await signCertificate(key, {
    schema: URI.certificate,
    repository: { owner: task.repository.owner, name: task.repository.name },
    ...{ issue: task.issue.number, submitter_login: 'dana', base_branch: task.baseline.branch },
    ...{ baseline_commit: BASE, candidate_digest: bundle.candidate_digest, task_digest: bundle.task_digest },
    ...{ policy_digest: task.policy_digest, evidence_digest: await digestWithout(bundle) },
    recipe_digest: RECIPE,
    files: changeset.files.map(({ path, op, after }) => ({ path, op, after })),
    issued_at: DECIDED,
    ...over,
  });
  return { ...bundle, certificate };
}

/** The same for a pull request that existed before. */
export async function reported(
  key: DeviceKey,
  bundle: Bundle,
  over: Partial<Parameters<typeof signCheckReport>[1]> = {},
): Promise<Evidence> {
  const { task } = bundle;
  const certificate = await signCheckReport(key, {
    schema: URI.check,
    repository: { owner: task.repository.owner, name: task.repository.name },
    ...{ pull_request: task.issue.number, head_commit: HEAD, base_branch: 'main', merge_base: BASE },
    result: bundle.gate.decision === 'qualified' ? 'no_objection' : 'objections',
    ...{ candidate_digest: bundle.candidate_digest, task_digest: bundle.task_digest },
    ...{ policy_digest: task.policy_digest, evidence_digest: await digestWithout(bundle) },
    issued_at: DECIDED,
    ...over,
  });
  return { ...bundle, certificate };
}

const digestWithout = (bundle: Bundle): Promise<string> => evidenceDigest(bundle as Evidence);

/** What GitHub answers, by path. */
export type Pages = Map<string, unknown>;
export const gistPath = ({ proof }: Signer): string => `/gists/${proof.gist}/${proof.version}`;
export const userPath = ({ proof }: Signer): string => `/user/${proof.account}`;
export const gistPage = ({ key, login, proof }: Signer, text = proofText(key.deviceId, BOARD)): object => ({
  ...{ id: proof.gist, public: false, owner: { login, id: proof.account } },
  files: { 'hands.txt': { content: text } },
  history: [{ version: proof.version }],
});

/**
 * Everything at GitHub about a pull request that holds exactly the change in this evidence, by path. `rules` is the
 * project's own file, and the pull request was opened when the main branch was at the commit where the change starts.
 */
export async function pullPages(
  evidence: Evidence,
  { rules = rulesFile(), ...pull }: { rules?: string; number: number; body: string; user: object },
): Promise<Pages> {
  const { task, changeset } = evidence;
  const repo = `/repos/${task.repository.owner}/${task.repository.name}`;
  const [start, blob] = [task.baseline.commit, { mode: '100644', type: 'blob' }];
  const head = task.pull_request?.head_commit ?? HEAD;
  const main = task.baseline.branch;
  const tree = (files: [path: string, sha: string | null][]): object => ({
    truncated: false,
    tree: files.flatMap(([path, sha]) => (sha === null ? [] : [{ path, sha, ...blob }])),
  });
  const own: [string, string] = [POLICY_PATH, 'f'.repeat(40)];
  const compared = {
    ...{ total_commits: 1, merge_base_commit: { sha: start } },
    commits: [{ commit: { message: task.pull_request ? 'Fix it' : await messageFor(evidence) } }],
    files: changeset.files.map(({ path, op, after }) => ({
      ...{ filename: path, sha: after },
      status: { add: 'added', modify: 'modified', delete: 'removed' }[op],
    })),
  };
  return new Map<string, unknown>([
    [
      `${repo}/issues/${task.issue.number}`,
      {
        created_at: new Date(DECIDED - 30 * 24 * 60 * 60_000).toISOString(),
        user: { login: 'reporter', type: 'User' },
      },
    ],
    [`${repo}/issues/${task.issue.number}/events?per_page=100&page=1`, []],
    [
      `${repo}/pulls/${pull.number}`,
      {
        ...{ ...pull, merged: false, head: { sha: head } },
        base: { ref: main, sha: start, repo: { default_branch: main } },
      },
    ],
    [`${repo}/compare/${start}...${head}`, compared],
    [`${repo}/compare/${main}...${head}`, compared],
    [`${repo}/git/trees/${start}`, tree([own, ...changeset.files.map(before)])],
    [`${repo}/git/trees/${main}`, tree([own, ...changeset.files.map(before)])],
    [`${repo}/git/trees/${head}`, tree([own, ...changeset.files.map(after)])],
    [`${repo}/git/blobs/${own[1]}`, filePage(rules)],
    [`${repo}/contents/${POLICY_PATH}`, filePage(rules)],
  ]);
}
type File = Changeset['files'][number];
const before = ({ path, before }: File): [string, string | null] => [path, before];
const after = ({ path, after }: File): [string, string | null] => [path, after];

/** The proofs of everybody who was made so far. */
export function pages(): Pages {
  const found: Pages = new Map();
  const issue = '/repos/org/project/issues/7';
  found.set(issue, {
    created_at: new Date(DECIDED - 30 * 24 * 60 * 60_000).toISOString(),
    user: { login: 'reporter', type: 'User' },
  });
  found.set(`${issue}/events?per_page=100&page=1`, []);
  for (const person of everybody) {
    found.set(gistPath(person), gistPage(person));
    found.set(userPath(person), {
      ...{ id: person.proof.account, login: person.login, type: 'User' },
      created_at: `${1914 + person.proof.account}-03-01T00:00:00Z`,
    });
  }
  return found;
}
