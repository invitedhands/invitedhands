import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildFileChange, digestOf, type Evidence, generateKey } from '@invitedhands/protocol';
import {
  bundleOf,
  CHANGE,
  HEAD,
  type Made,
  pages,
  pullPages,
  reported,
  rulesFile,
  taskFor,
  team,
  tester,
  WITH_TESTS,
} from '../../github/test/signed-evidence.ts';

/** Runs the committed bundle as GitHub would. A preload script stands in for the network. */

const dir = mkdtempSync(join(tmpdir(), 'invitedhands-action-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const service = (await generateKey()).key;

function run(
  body: string,
  ref: string,
  boardStatus = 404,
  answer: object = {},
  /** Texts and accounts at GitHub, by path. */
  pages: ReadonlyMap<string, unknown> = new Map(),
  /** The branch as GitHub has it now, and what runs. */
  { live = ref, entry = 'packages/action/dist/index.mjs' } = {},
): { code: number | null; out: string } {
  const event = join(dir, 'event.json');
  const preload = join(dir, 'network.mjs');
  writeFileSync(event, JSON.stringify({ pull_request: { number: 5, head: { ref } } }));
  writeFileSync(
    preload,
    `const pages = ${JSON.stringify(Object.fromEntries(pages))};
    globalThis.fetch = async (url) => {
      const { pathname, search } = new URL(url);
      const page = pages[pathname + search] ?? pages[pathname];
      return page !== undefined
        ? new Response(JSON.stringify(page))
        : /^\\/(gists|user)\\//.test(pathname)
        ? new Response('{}', { status: 404 })
        : String(url).startsWith('https://verify.example')
        ? new Response(${JSON.stringify(JSON.stringify(answer))}, { status: ${boardStatus} })
        : new Response(JSON.stringify({ body: ${JSON.stringify(body)}, user: { login: 'x' }, base: { ref: 'main', sha: '${'b'.repeat(40)}', repo: { default_branch: 'main' } }, head: { sha: '${HEAD}', ref: ${JSON.stringify(live)} } }));
    };`,
  );
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, entry], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: 'org/project',
      INPUT_BOARD: 'https://verify.example',
      'INPUT_BOARD-KEY': service.publicKey,
    },
  });
  return { code: child.status, out: child.stdout + child.stderr };
}

test('ordinary pull requests pass, and ones that borrow our branch name do not', () => {
  assert.equal(run('Fix a typo', 'fix/typo').code, 0);
  const pretender = run('Totally verified', 'ai-contribution/issue-1-000000000000');
  assert.equal(pretender.code, 1);
  assert.match(pretender.out, /::error/);
});

test('the branch counts as GitHub has it now, and not only as the event had it', () => {
  // From the source, so that it holds before the next build.
  const entry = 'packages/action/index.ts';
  const renamed = run('Fix', 'fix', 404, {}, new Map(), { live: 'ai-contribution/issue-1-0', entry });
  assert.equal(renamed.code, 1, renamed.out);
  assert.match(renamed.out, /named like a verified contribution/);
  assert.equal(run('Fix', 'fix', 404, {}, new Map(), { entry }).code, 0);
});

test('an invented code fails, and so does a service that cannot be reached', () => {
  const body = `Verification code: sha256:${'1'.repeat(64)}`;
  assert.match(run(body, 'x').out, /never issued/);
  assert.equal(run(body, 'x').code, 1);
  assert.equal(run(body, 'x', 500).code, 1);
});

const RULES = 'checks: {}\n';
/** A report about a pull request that existed before, and everything that GitHub shows about it. */
async function existing(
  reviewers: [string, string],
  made: Partial<Made> = {},
  rules = RULES,
): Promise<{ report: Evidence; pull: ReadonlyMap<string, unknown> }> {
  const task = await taskFor(
    {
      ...{ type: 'pull_request', pull_request: { head_commit: HEAD, author: 'x' } },
      issue: { number: 5, content_digest: await digestOf('x') },
    },
    rules,
  );
  const seats = (await team(...reviewers)).slice(1);
  const report = await reported(service, await bundleOf({ seats, task, ...made }));
  const about = { number: 5, body: 'Fix a typo', user: { login: 'x' }, rules: rulesFile(rules) };
  return { report, pull: await pullPages(report, about) };
}

test('a report about this commit passes, objections warn, and neither excuses a borrowed branch name', async () => {
  const steps = (await buildFileChange('.github/workflows/ci.yml', null, 'on: push\n'))!;
  const [ann, bob] = (await team('ann', 'bob')).slice(1);
  const good = await existing(
    ['ann', 'bob'],
    { seats: [ann!, bob!, await tester()], changeset: { ...CHANGE, files: [steps] } },
    `${RULES}${WITH_TESTS}`,
  );
  const shown = new Map([...good.pull, ...pages()]);
  const checked = run('Fix a typo', 'fix/typo', 200, good.report, shown);
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /::notice .*Checked/);
  assert.match(
    checked.out,
    /::notice title=What they looked at::.* commit [0-9a-f]{40}, from which it started/,
  );
  assert.match(checked.out, /::warning title=Look at these files::also changes .*ci\.yml/);

  // The finding is text by a stranger, so it must not be able to give commands to GitHub.
  const finding = {
    ...{ severity: 'high' as const, category: 'data_exposure' as const, path: null, line: null },
    summary: 'leaks a token\n::error::gotcha',
  };
  const against = await existing(['ann', 'bob'], {
    seats: [ann!, { ...bob!, signed: { verdict: 'fail', findings: [finding] } }],
    gate: { decision: 'changes_requested' },
  });
  const objections = run('Fix', 'fix/typo', 200, against.report, new Map([...against.pull, ...pages()]));
  assert.equal(objections.code, 0, objections.out);
  assert.match(objections.out, /::warning .*Objections/);
  assert.match(
    objections.out,
    /^- A serious security problem\. The reviewer wrote: "leaks a token ::error::gotcha"$/m,
  );
  assert.match(objections.out, /^- One review looked for mistakes and one looked for security problems\./m);

  const pretender = run('Fix a typo', 'ai-contribution/issue-1-000000000000', 200, good.report, shown);
  assert.equal(pretender.code, 1);
  assert.match(pretender.out, /named like a verified contribution/);
});

test('who signed stands next to the result, whole and with every name', async () => {
  const { report, pull } = await existing([
    'ann-with-a-rather-long-name-of-her-own',
    'bob-with-a-rather-long-name-of-his-own',
  ]);
  const { code, out } = run('Fix a typo', 'fix/typo', 200, report, new Map([...pull, ...pages()]));
  assert.equal(code, 0, out);
  assert.match(out, /::notice title=Who signed::Checked at GitHub, not with us: two accounts signed/);
  assert.match(
    out,
    /`bob-with-.*-own` \(since \d{4}\)\. Nobody can show that they are two different people\.\n/,
  );
  const alone = run('Fix a typo', 'fix/typo', 200, report, pull);
  assert.match(alone.out, /::notice .*GitHub does not show who made it/, 'without proof it is no report');
  assert.doesNotMatch(alone.out, /Who signed/);
});
