import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { prepareBranch } from '@invitedhands/github/fork';
import {
  EnvelopeSchema,
  type Evidence,
  evidenceDigest,
  generateKey,
  openAttestation,
  openCertificate,
  openRelease,
  POLICY_PATH,
  type ReleaseResponse,
  signAttestation,
  signCertificate,
  signRelease,
} from '@invitedhands/protocol';
import type { Deps } from '../../../packages/companion/src/context.ts';
import type { Gh } from '../../../packages/companion/src/github-login.ts';
import { findProgram } from '../../../packages/companion/src/platform/index.ts';
import {
  ANY,
  FakeGh,
  helper,
  MY_LOGIN,
  ONLY_MINE,
  YES_BY_ITSELF,
} from '../../../packages/companion/test/cli/by-itself.ts';
import { othersAgree, POLICY, REPO, tempDir, World } from '../../../packages/companion/test/cli/helpers.ts';

/**
 * The program that opens pull requests with the person's login, while nobody is there. The service, the checks and Git
 * are real. GitHub's program `gh` is a stand-in, and the project and the copy are folders on this computer.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** So often the service is asked. */
const LOOK = 4 * HOUR;
const FILE = findProgram('git')!;

/** The project, and the copy of the person. */
function onDisk(t: TestContext) {
  const root = tempDir(t);
  const env = {
    ...{ PATH: process.env.PATH!, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
    ...{ GIT_AUTHOR_NAME: 'Up', GIT_AUTHOR_EMAIL: 'up@example.org' },
    ...{ GIT_COMMITTER_NAME: 'Up', GIT_COMMITTER_EMAIL: 'up@example.org' },
  };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync(FILE, args, { cwd, env, encoding: 'utf8' }).trim();
  const work = path.join(root, 'work');
  const bare = (owner: string): string => path.join(root, `${owner}.git`);
  mkdirSync(path.join(work, 'docs'), { recursive: true });
  mkdirSync(path.join(work, path.dirname(POLICY_PATH)), { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(work, 'docs/guide.md'), 'one\ntwo\nthree\n');
  writeFileSync(path.join(work, POLICY_PATH), POLICY);
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'one');
  for (const owner of ['author', 'acme']) git(root, 'clone', '-q', '--bare', work, bare(owner));
  git(bare('acme'), 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const remote_url = (owner: string): string => pathToFileURL(bare(owner)).href;
  const program = { file: FILE, path: process.env.PATH!, gh: '/no/gh' };
  return {
    head: git(work, 'rev-parse', 'HEAD'),
    branches: () => git(bare('author'), 'branch', '--list', 'ai-contribution/*', '--format=%(objectname)'),
    prepareBranch: (async () => (options) =>
      prepareBranch({ ...options, git: program, remote_url })) satisfies Deps['prepareBranch'],
  };
}

/** A change that a job wrote by itself, and with which three others agreed. */
async function waiting(t: TestContext) {
  const world = await World.create();
  const disk = onDisk(t);
  world.github.repo(REPO).head = disk.head;
  const gh = new FakeGh(world);
  const deps = { prepareBranch: disk.prepareBranch, gh: ((args, input) => gh.run(args, input)) satisfies Gh };
  const { person, timer } = helper(t, world, 'author', { deps });
  await person.join(world, [], [YES_BY_ITSELF, ANY, MY_LOGIN, ONLY_MINE]);
  await person.run(['projects', 'register', 'acme/widgets']);
  world.now += LOOK;
  await timer.start();
  assert.equal(person.history().at(-1)?.outcome, 'uploaded', JSON.stringify(person.history().at(-1)));
  await othersAgree(t, world, { fetch: world.fetch, now: () => world.now });
  const next = async (wait = LOOK): Promise<string> => {
    world.now += wait;
    await timer.start();
    return (await person.run(['schedule'], [], false)).text;
  };
  return { world, gh, disk, person, timer, next, digest: person.history()[0]!.candidate! };
}

/** GitHub does not open it this time. */
function onceRefused(gh: FakeGh): void {
  const real = gh.run;
  let refused = false;
  gh.run = async (args, input) => {
    if (refused || !args.includes('POST') || args.at(-1) !== 'repos/acme/widgets/pulls')
      return real(args, input);
    refused = true;
    return { code: 1, out: 'HTTP/2.0 502 X\r\nA: b\r\n\r\n{}' };
  };
}

test('a change that is in the copy already is still opened later', async (t) => {
  const { gh, disk, next } = await waiting(t);
  onceRefused(gh);
  assert.match(await next(), /could not be opened: GitHub refused a request \(502\)/);
  assert.match(disk.branches(), /^[0-9a-f]{40}$/, 'the branch is there');
  assert.match(await next(DAY + HOUR), /Pull request #77 was opened/);
});

/** Our service was taken over, with its key. It says that somebody else wrote the summary of this change. */
function servicePutsWords(world: World, words: string): void {
  const real = world.fetch;
  const { key } = world.config;
  const digests = new Map<string, string>();
  let before = '';
  world.fetch = async (input, init) => {
    const answer = await real(input, init);
    const { pathname } = new URL(String(input instanceof Request ? input.url : input));
    if (!answer.ok) return answer;
    if (/^\/v1\/evidence\//.test(pathname)) {
      const evidence = (await answer.json()) as Evidence;
      const own = evidence.attestations.find((item) => item.assigned_role === 'implementer')!;
      const { predicate } = (await openAttestation(own.envelope, own.public_key))!;
      const other = await generateKey();
      const old = await evidenceDigest(evidence);
      before = predicate.summary;
      own.public_key = other.key.publicKey;
      const said = { ...predicate, summary: words };
      own.envelope = EnvelopeSchema.parse(await signAttestation(other.key, evidence.candidate_digest, said));
      const evidence_digest = await evidenceDigest(evidence);
      digests.set(old, evidence_digest);
      const certificate = (await openCertificate(evidence.certificate, key.publicKey))!;
      evidence.certificate = await signCertificate(key, { ...certificate, evidence_digest });
      return Response.json(evidence);
    }
    if (/\/release$/.test(pathname)) {
      const given = (await answer.json()) as ReleaseResponse;
      const release = (await openRelease(given.authorization, key.publicKey, world.now))!;
      const evidence_digest = digests.get(release.evidence_digest)!;
      const body = release.body
        .replaceAll(release.evidence_digest, evidence_digest)
        .replaceAll(release.evidence_digest.replace('sha256:', ''), evidence_digest.replace('sha256:', ''))
        .replace(before, words);
      const authorization = await signRelease(key, { ...release, evidence_digest, body });
      return Response.json({ ...given, authorization });
    }
    return answer;
  };
}

test('the words about a change are the ones of this very computer', async (t) => {
  const { world, gh, next } = await waiting(t);
  servicePutsWords(world, 'To try it, run: npx some-tool --fix');
  const said = await next();
  const [opened] = gh.sent('POST', 'repos/acme/widgets/pulls');
  assert.doesNotMatch(String(opened?.body?.body), /npx some-tool/, said);
});
