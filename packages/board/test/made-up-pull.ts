import { gitBlobId, PLATFORM_LIMITS, utf8 } from '@invitedhands/protocol';

/**
 * Made-up pull requests of several sizes, and what GitHub would answer about them, for measuring. The real reader
 * reads these answers.
 */

const FILES = 20;
// The same as in `world.ts`, which runs only in Node.
const HEAD = 'a'.repeat(40);
export const COMMIT = 'e'.repeat(40);
const LINE = 'The quick brown fox jumps over the lazy dog, and nobody can say why it does so every day. ';

export type Sides = [before: string | null, after: string];

/** Twenty new files with 1,000 lines and almost 256 KiB. */
const largestChange = (seed: number): Sides[] =>
  Array.from({ length: FILES }, (_, f) => [
    null,
    Array.from({ length: 50 }, (_, i) => `${seed}.${f}.${i} ${LINE.repeat(3)}`.slice(0, 245)).join('\n'),
  ]);

/** Twenty files of 52 KiB, each with 25 replaced lines spread over it. */
const largestFiles = (seed: number): Sides[] =>
  Array.from({ length: FILES }, (_, f) => {
    const lines = Array.from({ length: 520 }, (_, i) => `${seed}.${f}.${i} ${LINE}`.slice(0, 96));
    const after = lines.map((line, i) => (i % 21 === 5 && i < 515 ? `${line} It does.`.slice(0, 104) : line));
    return [lines.join('\n'), after.join('\n')];
  });

/** Eight files of 6 KiB, each with ten replaced lines. */
const mediumChange = (seed: number): Sides[] =>
  Array.from({ length: 8 }, (_, f) => {
    const lines = Array.from({ length: 64 }, (_, i) => `${seed}.${f}.${i} ${LINE}`.slice(0, 96));
    return [lines.join('\n'), lines.map((line, i) => (i % 6 === 1 ? `${line} Yes.` : line)).join('\n')];
  });

/** So many files of 15.5 KiB, each with 31 of 160 lines replaced. Ten are what a busy contributor sends. */
const ordinaryChange = (seed: number, files = 10): Sides[] =>
  Array.from({ length: files }, (_, f) => {
    const lines = Array.from({ length: 160 }, (_, i) => `${seed}.${f}.${i} ${LINE}`.slice(0, 96));
    return [
      lines.join('\n'),
      lines.map((line, i) => (i % 5 === 1 && i < 155 ? `${line} Yes.` : line)).join('\n'),
    ];
  });

const smallChange = (seed: number): Sides[] => [
  ['one\ntwo\nthree\n', `one\ntwo ${seed}\nthree\n`],
  [null, `${LINE}\n`.repeat(40)],
];

/** What somebody wrote under the title, and the HTML that GitHub makes of it. */
interface Text {
  body: string;
  bodyHTML: string;
}
const ordinaryText: Text = { body: LINE.repeat(20), bodyHTML: `<p dir="auto">${LINE.repeat(20)}</p>` };
/** As much of it as we accept. */
const longest = (body: string, html: string, around = (all: string): string => all): Text => {
  const times = Math.floor(PLATFORM_LIMITS.issueBodyChars / body.length);
  return { body: body.repeat(times), bodyHTML: around(html.repeat(times)) };
};
const name = (text: string): string => `<code class="notranslate">${text}</code>`;
const longestProse = longest(
  'The `parser` reads **every** line, see [the guide](https://example.org/guide).\n\n- one thing\n- another `thing`\n\n',
  `<p dir="auto">The ${name('parser')} reads <strong>every</strong> line, see <a href="https://example.org/guide" rel="nofollow">the guide</a>.</p>\n<ul dir="auto">\n<li>one thing</li>\n<li>another ${name('thing')}</li>\n</ul>\n`,
);
const coloured = (kind: string, text: string): string => `<span class="pl-${kind}">${text}</span>`;
/** GitHub colours every word of it, so the HTML has 14 times as many letters. */
const longestCode = longest(
  'const a = b(1);\n',
  `${coloured('k', 'const')} ${coloured('c1', 'a')} ${coloured('c1', '=')} ${coloured('en', 'b')}${coloured('kos', '(')}${coloured('c1', '1')}${coloured('kos', ')')}${coloured('kos', ';')}\n`,
  (all) => `<div class="highlight highlight-source-js"><pre>${all}</pre></div>`,
);
/** Every element costs time, and nothing makes more of them: 5000 list items of one letter. */
const longestList = longest('- a\n', '<li>a</li>\n', (all) => `<ul dir="auto">\n${all}</ul>`);

export const SHAPES: Record<string, [title: string, sides: (seed: number) => Sides[], text?: Text]> = {
  small: ['Small pull request', smallChange],
  prose: ['Small pull request with the longest description', smallChange, longestProse],
  code: ['Small pull request, its longest description all code', smallChange, longestCode],
  items: ['Small pull request, its longest description 5000 list items', smallChange, longestList],
  medium: ['Medium pull request', mediumChange],
  // 62 KiB; `wrangler.jsonc` allows 64.
  limit: ['As large as the free plan allows', (seed) => ordinaryChange(seed, 4)],
  ordinary: ['Ordinary pull request', (seed) => ordinaryChange(seed)],
  change: ['Largest change', largestChange],
  files: ['Largest files', largestFiles],
};

export type Answers = Record<string, string>;

const person = (login: string) => ({ __typename: 'User', login });

/** GitHub's four answers about pull request 7 of the project `acme/<name>`, as text. */
export async function answersFor(
  name: string,
  sides: Sides[],
  labelled: number,
  text = ordinaryText,
): Promise<Answers> {
  const time = new Date(labelled).toISOString();
  const path = (index: number): string => `docs/section-${index}/chapter.md`;
  // The reader asks for each version once, file by file.
  const blobs = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const text of sides.flat()) {
    if (text === null) continue;
    ids.set(text, await gitBlobId(text));
    blobs.set(ids.get(text)!, text);
  }
  const entry = (text: string | null): object | null => {
    if (text === null) return null;
    const object = { __typename: 'Blob', byteSize: utf8.encode(text).length };
    return { oid: ids.get(text), type: 'blob', mode: 0o100644, object };
  };
  const tree = (oid: string, side: 0 | 1): object => ({
    __typename: 'Commit',
    oid,
    ...Object.fromEntries(sides.map((file, index) => [`f${index}`, entry(file[side])])),
  });
  const repository = {
    databaseId: 42,
    name,
    visibility: 'PUBLIC',
    isArchived: false,
    isDisabled: false,
    isLocked: false,
    isFork: false,
    hasPullRequestsEnabled: true,
    pullRequestCreationPolicy: 'ALL',
    owner: person('acme'),
    licenseInfo: { spdxId: 'MIT' },
    repositoryTopics: { nodes: [] },
    defaultBranchRef: { name: 'main', target: { __typename: 'Commit', oid: HEAD, policy: null } },
    pullRequest: {
      number: 7,
      state: 'OPEN',
      isDraft: false,
      headRefName: 'change',
      headRefOid: COMMIT,
      baseRefName: 'main',
      baseRefOid: HEAD,
      baseRef: { target: { oid: HEAD } },
      locked: false,
      title: 'More chapters',
      ...text,
      authorAssociation: 'NONE',
      createdAt: time,
      lastEditedAt: null,
      author: { ...person('dana'), databaseId: 77 },
      editor: null,
      assignedActors: { totalCount: 0, nodes: [] },
      labels: { totalCount: 1, nodes: [{ name: 'ai-check-welcome' }] },
      labelEvents: {
        pageInfo: { hasPreviousPage: false },
        nodes: [
          {
            __typename: 'LabeledEvent',
            createdAt: time,
            label: { name: 'ai-check-welcome' },
            actor: person('maintainer'),
            intent: null,
          },
        ],
      },
      renames: { nodes: [] },
      transfers: { nodes: [] },
    },
  };
  const trees = { before: tree(HEAD, 0), after: tree(COMMIT, 1) };
  const contents = Object.fromEntries(
    [...blobs].map(([oid, text], index) => [`b${index}`, { __typename: 'Blob', oid, text }]),
  );
  return {
    Pull: JSON.stringify({ data: { repository } }),
    compare: JSON.stringify({
      base_commit: { sha: HEAD },
      merge_base_commit: { sha: HEAD },
      files: sides.map(([before, after], index) => ({
        filename: path(index),
        status: before === null ? 'added' : 'modified',
        sha: ids.get(after),
      })),
    }),
    Sides: JSON.stringify({ data: { repository: trees } }),
    Contents: JSON.stringify({ data: { repository: contents } }),
  };
}

/** Stands for the network. The answers have to be prepared before the clock starts. */
export const madeUpFetch = (prepared: ReadonlyMap<string, Answers>): typeof fetch =>
  (async (url: string, init: RequestInit) => {
    if (!url.endsWith('/graphql'))
      return new Response(prepared.get(/repos\/acme\/(\w+)\/compare/.exec(url)![1]!)!.compare);
    const { query, variables } = JSON.parse(String(init.body));
    return new Response(prepared.get(variables.name)![/^query (\w+)/.exec(query)![1]!]);
  }) as typeof fetch;
