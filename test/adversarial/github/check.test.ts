import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPullRequestUrl, type PullCheckResult } from '@invitedhands/github';
import {
  buildFileChange,
  type Changeset,
  candidateDigest,
  type Evidence,
  generateKey,
  POLICY_PATH,
  URI,
} from '@invitedhands/protocol';
import {
  bundleOf,
  certified,
  DECIDED,
  filePage,
  type Made,
  messageFor,
  pages,
  reported,
  rulesFile,
  signer,
  taskFor,
  team,
} from '../../../packages/github/test/signed-evidence.ts';

/**
 * Attacks on "is this pull request exactly what was verified?". The fake GitHub below has branches made of real
 * trees, and derives the file list from them, so an attack changes the branch and not just one answer.
 */

const board = (await generateKey()).key;
const BASE = 'a'.repeat(40);
const HEAD = 'c'.repeat(40);
const EVIL = 'd'.repeat(40);
const changeset: Changeset = {
  schema: URI.candidate,
  baseline_commit: BASE,
  files: [
    (await buildFileChange('docs/a.md', 'one\n', 'two\n'))!,
    (await buildFileChange('docs/old.md', 'same\ntext\n', null))!,
    (await buildFileChange('docs/new.md', null, 'same\ntext\n'))!,
    (await buildFileChange('docs/run.md', 'echo one\n', 'echo two\n'))!,
  ],
};
const code = await candidateDigest(changeset);
const DANA = { login: 'dana', id: (await signer('dana')).proof.account };
/** The change with this title. Three real signatures, and GitHub shows whose they are. */
const bundle = await bundleOf({
  changeset,
  task: await taskFor({ untrusted: { title: 'Fix it', body: '' } }),
});
const honest = await certified(board, bundle);
const elsewhere = await certified(
  board,
  await bundleOf({
    changeset,
    task: await taskFor({ repository: { host: 'github.com', owner: 'mallory', name: 'project' } }),
  }),
);

type Tree = Record<string, { sha: string; mode: string }>;
const RULES_BLOB = 'f'.repeat(40);
const before: Tree = {
  [POLICY_PATH]: { sha: RULES_BLOB, mode: '100644' },
  'README.md': { sha: '1'.repeat(40), mode: '100644' },
  ...Object.fromEntries(
    changeset.files
      .filter((file) => file.before !== null)
      .map((file) => [
        file.path,
        { sha: file.before!, mode: file.path === 'docs/run.md' ? '100755' : '100644' },
      ]),
  ),
};
const verified = (): Tree => {
  const tree = structuredClone(before);
  for (const file of changeset.files) {
    if (file.after === null) delete tree[file.path];
    else tree[file.path] = { sha: file.after, mode: tree[file.path]?.mode ?? '100644' };
  }
  return tree;
};

interface World {
  /** Trees by commit. */
  commits: Record<string, Tree>;
  /** Head commit at each successive request, the last one repeating. */
  heads: string[];
  pull: Record<string, unknown>;
  /** Where the branch really starts. */
  start: string;
  /** What the service answers about a pull request without a code. Null: nobody checked it. */
  report: unknown;
  /** The service holds an older result for the same change in somebody else's repository. */
  copied: boolean;
  /** GitHub reports a deletion plus an identical addition as one rename. */
  detect_renames: boolean;
  /** The project's own file at the commit where the change starts. */
  rules: string;
  /** What the commit says. */
  message: string;
  /** What GitHub says about the commit besides. */
  commit: { author?: { id: number } | null; commit?: object };
  evidence: Evidence;
}

const MESSAGE = await messageFor(honest);

async function check(attack: (world: World) => void = () => {}): Promise<PullCheckResult> {
  const world: World = {
    commits: { [BASE]: before, [HEAD]: verified() },
    heads: [HEAD],
    pull: {},
    start: BASE,
    report: null,
    copied: false,
    detect_renames: false,
    rules: rulesFile(),
    message: MESSAGE,
    commit: {},
    evidence: honest,
  };
  attack(world);
  let call = 0;
  const known = pages();
  const head = (): string => world.heads[Math.min(call++, world.heads.length - 1)]!;
  const files = (commit: string) => {
    const tree = world.commits[commit]!;
    const names = [...new Set([...Object.keys(before), ...Object.keys(tree)])].sort();
    const changed = names.flatMap((filename) => {
      const [old, now] = [before[filename], tree[filename]];
      if (old && now && old.sha === now.sha && old.mode === now.mode) return [];
      if (!now) return [{ filename, status: 'removed', sha: old!.sha }];
      return [{ filename, status: old ? 'modified' : 'added', sha: now.sha }];
    });
    if (!world.detect_renames) return changed;
    return changed.flatMap((entry) => {
      const twin = changed.find((other) => other.sha === entry.sha && other.status !== entry.status);
      if (entry.status === 'removed' && twin) return [];
      if (entry.status === 'added' && twin)
        return [{ ...entry, status: 'renamed', previous_filename: twin.filename }];
      return [entry];
    });
  };
  return checkPullRequestUrl('https://github.com/org/project/pull/5', {
    board: 'https://verify.example',
    board_key: board.publicKey,
    fetch: (async (address: string) => {
      const url = new URL(address);
      const json = (value: unknown): Response => new Response(JSON.stringify(value));
      if (url.host === 'verify.example' && url.pathname.startsWith('/v1/checks/'))
        return world.report === null ? new Response('{}', { status: 404 }) : json(world.report);
      if (url.host === 'verify.example') {
        // Like the real service: without a repository, the first result with this code is the answer.
        const ours = !world.copied || url.searchParams.get('repository')?.toLowerCase() === 'org/project';
        return json(ours ? world.evidence : elsewhere);
      }
      if (
        url.pathname.endsWith(`/git/blobs/${RULES_BLOB}`) ||
        url.pathname.endsWith(`/contents/${POLICY_PATH}`)
      )
        return json(filePage(world.rules));
      if (/^\/(?:gists|user)\//.test(url.pathname))
        return new Response(JSON.stringify(known.get(url.pathname)), {
          status: known.has(url.pathname) ? 200 : 404,
        });
      if (url.pathname.includes('/issues/')) {
        if (url.pathname.endsWith('/events')) return json([]);
        return json({
          created_at: new Date(DECIDED - 30 * 24 * 60 * 60_000).toISOString(),
          user: { login: 'reporter', type: 'User' },
        });
      }
      const pinned = /\/(?:git\/trees|commits)\/([0-9a-f]{40})/.exec(url.pathname)?.[1];
      const range = /\/compare\/[^/]*\.\.\.([0-9a-f]{40})$/.exec(url.pathname)?.[1];
      if (pinned)
        return json({
          truncated: false,
          tree: Object.entries(world.commits[pinned]!).map(([path, entry]) => ({
            path,
            type: 'blob',
            ...entry,
          })),
        });
      if (range)
        return json({
          files: files(range),
          total_commits: world.pull.commits ?? 1,
          commits: Array.from({ length: Number(world.pull.commits ?? 1) }, () => ({
            ...world.commit,
            commit: { message: world.message, ...world.commit.commit },
          })),
          merge_base_commit: { sha: world.start },
        });
      const current = head();
      if (url.pathname.endsWith('/files')) return json(files(current));
      return json({
        body: `Verification code: \`${code}\``,
        user: DANA,
        changed_files: files(current).length,
        commits: 1,
        base: { ref: 'main', sha: BASE, repo: { default_branch: 'main' } },
        head: { sha: current },
        ...world.pull,
      });
    }) as typeof fetch,
  });
}

test('control: the verified branch is genuine', async () => {
  const result = await check();
  assert.equal(result.status, 'genuine', result.problems.join());
});

test('the same change in somebody else’s repository does not make an honest code look forged', async () => {
  const result = await check((world) => {
    world.copied = true;
  });
  assert.equal(result.status, 'genuine', result.problems.join());
});

test('a branch changed after verification is never genuine', async () => {
  const attacks: Record<string, (tree: Tree) => void> = {
    'one more file': (tree) => {
      tree['src/backdoor.js'] = { sha: '9'.repeat(40), mode: '100644' };
    },
    'an unrelated file': (tree) => {
      tree['README.md'] = { sha: '9'.repeat(40), mode: '100644' };
    },
    'changed content': (tree) => {
      tree['docs/a.md']!.sha = '9'.repeat(40);
    },
    'reverted content': (tree) => {
      tree['docs/a.md'] = before['docs/a.md']!;
    },
    'became executable': (tree) => {
      tree['docs/new.md']!.mode = '100755';
    },
    'lost its executable bit': (tree) => {
      tree['docs/run.md']!.mode = '100644';
    },
    'became a symbolic link with the same blob': (tree) => {
      tree['docs/new.md']!.mode = '120000';
    },
    'became a submodule': (tree) => {
      tree['docs/new.md']!.mode = '160000';
    },
    'different letter case': (tree) => {
      tree['docs/A.md'] = tree['docs/a.md']!;
      delete tree['docs/a.md'];
    },
    'moved below a new folder': (tree) => {
      tree['docs/a.md/a.md'] = tree['docs/a.md']!;
      delete tree['docs/a.md'];
    },
    'deleted file restored': (tree) => {
      tree['docs/old.md'] = before['docs/old.md']!;
    },
  };
  for (const [name, attack] of Object.entries(attacks)) {
    const result = await check((world) => attack(world.commits[HEAD]!));
    assert.equal(result.status, 'altered', name);
  }
});

test('a genuine code in someone else’s pull request, or next to a second code, is not genuine', async () => {
  const pulls: Record<string, unknown>[] = [
    { user: { login: 'mallory' } },
    { user: null },
    { body: `\`${code}\` <!-- sha256:${'0'.repeat(64)} -->` },
    { body: `SHA256:${code.slice(7).toUpperCase()}` },
    { body: null },
  ];
  for (const pull of pulls)
    assert.notEqual(
      (
        await check((world) => {
          world.pull = pull;
        })
      ).status,
      'genuine',
      JSON.stringify(pull),
    );
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('a branch that is swapped while it is being checked is never genuine for the bad commit', async () => {
  // The attacker force-pushes back and forth. The first request sees the bad commit, the file list the good one.
  // In the second round the bad commit is back at the end, so reading the head again is not enough on its own.
  for (const heads of [
    [EVIL, HEAD],
    [EVIL, HEAD, EVIL],
  ]) {
    const result = await check((world) => {
      world.commits[EVIL] = {
        ...verified(),
        'src/backdoor.js': { sha: '9'.repeat(40), mode: '100755' },
      };
      world.heads = heads;
    });
    assert.ok(result.status !== 'genuine' || result.head_commit !== EVIL, `${heads.length} pushes`);
  }
});

test('commits added after verification are reported even when they cancel out', async () => {
  const result = await check((world) => {
    world.pull = { commits: 3 };
  });
  assert.notEqual(result.status, 'genuine');
});

test('a pull request moved to another target branch is not genuine', async () => {
  const result = await check((world) => {
    world.pull = { base: { ref: 'release-1.x', sha: BASE, repo: { default_branch: 'main' } } };
  });
  assert.notEqual(result.status, 'genuine');
});

test('an honest file move is genuine although GitHub reports it as a rename', async () => {
  const result = await check((world) => {
    world.detect_renames = true;
  });
  assert.equal(result.status, 'genuine', result.problems.join());
});

// ---- Second round. ----

test('a branch that starts at another commit than the verified one is not genuine', async () => {
  const result = await check((world) => {
    world.start = EVIL;
  });
  assert.equal(result.status, 'altered');
});

test('a dressed-up code is refused, not overlooked', async () => {
  const status = async (body: string): Promise<string> =>
    (
      await check((world) => {
        world.pull = { body };
      })
    ).status;
  assert.equal(await status('Fix a typo'), 'no_code', 'control');
  assert.equal(await status(`FROM node@sha256:${'1'.repeat(64)}`), 'no_code', 'control: an image digest');
  const fake = `sha256:${'9'.repeat(64)}`;
  const looks = [
    `<b>Verification code:</b> <code>${fake}</code>`,
    `V\u0435rification code: \`${fake}\``,
    `Verification&nbsp;code: ${fake}`,
    `Verification  code: ${fake}`,
    `Checked. Verification code: ${fake}`,
    `Verification code: [\`${fake}\`](https://verify.example/v1/evidence/${fake})`,
    `Verification code:\n\`${fake}\``,
  ];
  const overlooked: string[] = [];
  for (const body of looks)
    if ((await status(body)) === 'no_code') overlooked.push(body.replaceAll(fake, '…'));
  assert.deepEqual(overlooked, []);
});

/** What two people signed about pull request 5, which existed before. */
async function looked(made: Made = {}): ReturnType<typeof bundleOf> {
  const task = await taskFor(
    {
      ...{ type: 'pull_request', issue: { number: 5, content_digest: `sha256:${'5'.repeat(64)}` } },
      pull_request: { head_commit: HEAD, author: 'dana' },
    },
    CHECKS,
  );
  return bundleOf({ changeset, task, seats: (await team('ann', 'bob')).slice(1), ...made });
}
const CHECKS = 'checks: {}\n';

test('a report about a pull request without a code counts only for exactly what it names', async () => {
  const status = async (report: unknown, pull: Record<string, unknown> = {}): Promise<string> =>
    (
      await check((world) => {
        world.report = report;
        world.rules = rulesFile(CHECKS);
        world.pull = { body: 'Fix a typo', ...pull };
      })
    ).status;
  const signed = async (over: Parameters<typeof reported>[2] = {}, key = board) =>
    reported(key, await looked(), over);
  assert.equal(await status(null), 'no_code', 'control: nobody checked it');
  assert.equal(await status(await signed()), 'checked', 'control: a valid report');
  assert.equal(await status(await signed({ result: 'objections' })), 'objections');

  const stranger = (await generateKey()).key;
  const attacks: Record<string, Promise<string>> = {
    'another commit': status(await signed({ head_commit: EVIL })),
    'another pull request': status(await signed({ pull_request: 6 })),
    'another repository': status(await signed({ repository: { owner: 'org', name: 'other' } })),
    'another target branch': status(await signed(), {
      base: { ref: 'release', sha: BASE, repo: { default_branch: 'main' } },
    }),
    'another key': status(await signed({}, stranger)),
    'other evidence': status({ ...(await signed()), gate: { checks: [] } }),
    'added evidence': status({ ...(await signed()), extra: 1 }),
    'a certificate in place of a report': status(honest),
  };
  for (const [name, result] of Object.entries(attacks)) assert.notEqual(await result, 'checked', name);
  // And the other way round: a report never makes a code genuine.
  const swapped = await check((world) => {
    world.pull = { body: `Verification code: sha256:${'9'.repeat(64)}` };
  });
  assert.equal(swapped.status, 'forged');
});

test('while the service is down, a pull request without a code does not fail', async () => {
  const result = await check((world) => {
    world.pull = { body: 'Fix a typo' };
    world.report = 'not an answer';
  });
  assert.equal(result.status, 'no_code');
});

test('a report without objections still says that the change touches files that run by themselves', async () => {
  const note =
    'also changes files that run by themselves or decide what gets installed: .github/workflows/ci.yml';
  const checks = [{ id: 'paths_allowed', status: 'note' as const, detail: note }];
  const report = await reported(board, await looked({ gate: { checks } }));
  const result = await check((world) => {
    world.report = report;
    world.rules = rulesFile(CHECKS);
    world.pull = { body: 'Speed up the build' };
  });
  assert.equal(result.status, 'checked', 'control');
  assert.match(JSON.stringify(result), /ci\.yml/);
});

test('a commit that says more than ours is not genuine', async () => {
  // Whoever wrote the change can replace the commit by one with the same files. GitHub and other tools obey its words:
  // https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs
  const passed: string[] = [];
  for (const [what, message] of Object.entries({
    'switches off the workflows of the project': MESSAGE.replace('Fix it', 'Fix it [skip ci]'),
    'the same without brackets': `${MESSAGE}\n\nskip-checks: true\n`,
    'closes another issue': `${MESSAGE}\nFixes #99\n`,
    'makes a tool publish a new main version': MESSAGE.replace('Fix it', 'feat!: fix it'),
    'names somebody who signed nothing': `${MESSAGE}Signed-off-by: Maintainer <maintainer@example.org>\n`,
    'names other evidence in other words': `${MESSAGE}Evidence: sha256:${'0'.repeat(64)}\n`,
  })) {
    const { status } = await check((world) => {
      world.message = message;
    });
    if (status === 'genuine') passed.push(what);
  }
  assert.deepEqual(passed, []);
});

test('a commit under somebody else’s name is not genuine, and a sign-off cannot carry orders', async () => {
  const person = { name: 'dana', email: '7+dana@users.noreply.github.com' };
  const by = (author: { id: number } | null, commit: object = { author: person }) =>
    check((world) => {
      world.commit = { author, commit };
    });
  assert.equal((await by({ id: DANA.id })).status, 'genuine', 'control');
  assert.equal((await by(null)).status, 'genuine', 'an address that GitHub does not know');
  assert.equal((await by({ id: 1 })).status, 'altered');

  const rules = 'submission: {sign_off: dco}\n';
  const agreed = await bundleOf({ changeset, task: await taskFor({}, rules) });
  const evidence = await certified(board, agreed);
  const signed = async (name: string, email = person.email, line = `${name} <${email}>`) => {
    const { status } = await check((world) => {
      world.evidence = evidence;
      world.rules = rulesFile(rules);
      world.commit = { commit: { author: { name, email } } };
      world.message = `${plain}Signed-off-by: ${line}\n`;
    });
    return status;
  };
  const plain = await messageFor(evidence);
  assert.equal(await signed('dana'), 'genuine', 'control');
  assert.equal(await signed('dana', person.email, 'mira <mira@example.org>'), 'altered');
  for (const name of [
    'x [skip ci]',
    'Fixes #99',
    'Closes GH-99',
    'Fixes https://github.com/org/project/issues/9',
  ])
    assert.equal(await signed(name), 'altered', name);
  assert.equal(await signed('dana', 'a [skip ci]@example.org'), 'altered');
});

test('the name in a commit cannot carry orders either', async () => {
  // GitHub writes everybody who made a commit into the message of a squashed merge, and there `[skip ci]` counts:
  // https://github.blog/changelog/2019-12-19-improved-attribution-when-squashing-commits/
  const passed: string[] = [];
  for (const name of [
    '[skip ci]',
    'Fixes #99',
    'closes https://github.com/org/project/issues/9',
    '@org/everybody',
  ])
    for (const email of ['nobody@example.org', '[ci skip]@example.org']) {
      const { status } = await check((world) => {
        world.commit = { author: null, commit: { author: { name, email } } };
      });
      if (status === 'genuine') passed.push(`${name} <${email}>`);
    }
  assert.deepEqual(passed, []);
});

test('a commit without the fingerprint, or with a second one, is not genuine', async () => {
  const other = `Evidence sha256:${'0'.repeat(64)}`;
  for (const message of [
    'Fix it\n',
    MESSAGE.replace(/Evidence .*\n/, ''),
    MESSAGE.replace(/Evidence .*/, other),
    `${MESSAGE}\n${other}\n`,
    `${other}\n${MESSAGE}`,
    `${MESSAGE}\r\n  evidence   ${other.slice(9)}\n`,
  ]) {
    const { status } = await check((world) => {
      world.message = message;
    });
    assert.equal(status, 'altered', message);
  }
});
