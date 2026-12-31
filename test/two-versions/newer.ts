import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Makes a copy of our own code one version further. Each kind of change is an ordinary one, as it comes with every
 * version. `NEWER_VERSION` in the environment names the one that counts, or `everything` for all of them. `people`
 * stands for what other people send with a newer program, and that is none of the service.
 */

export const CHANGES = {
  'other words in the pull request': 'text',
  'one more check, another detail, and a note in place of a pass': 'checks',
  'other words and one more line about what the service knows': 'facts',
  'one more field in the evidence': 'evidence',
  'one more field in every answer': 'answers',
  'a reason and a kind of work that came later': 'words',
  'one more field in what the service signs': 'signed',
} as const;
type Change = (typeof CHANGES)[keyof typeof CHANGES] | 'people';

/** `code` stands in for the function `name` and calls it as `before`. */
interface Wrapped {
  file: string;
  name: string;
  change: Change;
  code: string;
}

const NEWER: Wrapped[] = [
  {
    ...{ file: 'protocol/src/pull-request.ts', name: 'renderPullRequest', change: 'text' },
    code: `(...given) => {
      const { title, body } = before(...given);
      return { title: title + ', in other words', body: body.replace('\\n\\n', '\\n\\nOne more sentence.\\n\\n') };
    }`,
  },
  {
    ...{ file: 'protocol/src/gate.ts', name: 'evaluateGate', change: 'checks' },
    code: `(...given) => {
      const gate = before(...given);
      const [first, second] = gate.checks.filter(({ status }) => status === 'pass');
      const checks = gate.checks.map((check) =>
        check === first ? { ...check, detail: check.detail + ', in other words' }
        : check === second ? { ...check, status: 'note' }
        : check);
      return { ...gate, checks: [...checks, { id: 'newer_check', status: 'note', detail: 'one more check' }] };
    }`,
  },
  {
    ...{ file: 'board/src/service/certifying.ts', name: 'accounts', change: 'facts' },
    code: `(...given) => [
      ...before(...given).map((fact) => ({ ...fact, detail: fact.detail + ', in other words' })),
      { id: 'newer_fact', status: 'note', detail: 'one more fact' },
    ]`,
  },
  {
    ...{ file: 'protocol/src/assistant-name.ts', name: 'assistantName', change: 'people' },
    code: `({ adapter, model }) => adapter + ' (' + model + ')'`,
  },
  {
    ...{ file: 'board/src/service/certifying.ts', name: 'earlierText', change: 'evidence' },
    code: `(...given) => ({ ...before(...given), newer_field: '"one more field"' })`,
  },
  {
    ...{ file: 'board/src/http.ts', name: 'createHandler', change: 'answers' },
    code: `(...given) => {
      const handle = before(...given);
      return async (request) => {
        const answer = await handle(request);
        // The evidence is signed as a whole, so nothing can stand beside it.
        if (/\\/v1\\/(?:evidence|checks)\\//.test(request.url)) return answer;
        return Response.json({ ...(await answer.json()), newer_field: 'one more field' }, answer);
      };
    }`,
  },
  {
    ...{ file: 'board/src/http.ts', name: 'createHandler', change: 'words' },
    code: `(...given) => {
      const handle = before(...given);
      return async (request) => {
        const answer = await handle(request);
        const said = answer.ok ? await answer.clone().json() : {};
        if (said.repositories) {
          const [first] = said.repositories;
          said.repositories.push({ ...first, name: 'newer', types: ['newer_kind'] });
        }
        if (said.reasons) said.reasons.push({ says: 'newer_sentence' });
        return said.repositories || said.reasons ? Response.json(said, answer) : answer;
      };
    }`,
  },
  ...[
    { file: 'protocol/src/release.ts', name: 'signRelease' },
    { file: 'protocol/src/certificate.ts', name: 'signCertificate' },
    { file: 'protocol/src/certificate.ts', name: 'signCheckReport' },
  ].map((one) => ({
    ...one,
    change: 'signed' as const,
    code: `(key, document) => before(key, { ...document, newer_field: 'one more field' })`,
  })),
];

/** What is no function gets one line more. */
const LINES: { file: string; after: string; line: string }[] = [
  ...[
    ['attestation', 'PredicateSchema'],
    ['release', 'ReleaseSchema'],
    ['certificate', 'CertificateSchema'],
    ['certificate', 'CheckReportSchema'],
  ].map(([file, name]) => ({
    file: `protocol/src/${file}.ts`,
    after: `export const ${name} = z.strictObject({\n`,
    line: '  newer_field: z.string().optional(),\n',
  })),
  {
    file: 'companion/test/cli/helpers.ts',
    after: "      summary: 'Corrected the second line.',\n",
    line: "      ...(process.env.NEWER_VERSION === 'people' && { newer_field: 'new' }),\n",
  },
];

/** Fails when the text stands there more than once or not at all. */
export function replaceOnce(path: string, from: string, to: string): void {
  const parts = readFileSync(path, 'utf8').split(from);
  assert.equal(parts.length, 2, `once in ${path}: ${from}`);
  writeFileSync(path, parts.join(to));
}

function wrap(folder: string, { file, name, change, code }: Wrapped): void {
  const path = join(folder, 'packages', file);
  const text = readFileSync(path, 'utf8');
  const old = `before_${change}_${name}`;
  const start = new RegExp(`^(export )?((?:async )?function )${name}(?=[(<])`, 'gm');
  assert.equal([...text.matchAll(start)].length, 1, `${file} has a function ${name}`);
  const exported = new RegExp(`^export (?:async )?function ${name}\\b`, 'm').test(text);
  const renamed = text.replace(start, `$2${old}`);
  writeFileSync(
    path,
    `${renamed}
${exported ? 'export ' : ''}function ${name}(...given) {
  const before = ${old};
  const newer = ${code};
  return ['${change}', 'everything'].includes(process.env.NEWER_VERSION ?? '') ? newer(...given) : before(...given);
}
`,
  );
}

export function makeNewer(folder: string): void {
  for (const wrapped of NEWER) wrap(folder, wrapped);
  for (const { file, after, line } of LINES) replaceOnce(join(folder, 'packages', file), after, after + line);
}
