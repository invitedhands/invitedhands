import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PROSE_FILES } from '@invitedhands/interop/ai-policy';
import { parsePolicy } from '@invitedhands/protocol';
import {
  accept,
  type CheckedDraft,
  checkDraft,
  type Decision,
  draftPrompt,
  foundDecisions,
  manualDefaults,
  type PolicyDraft,
  policyFile,
  survey,
} from '../../src/draft/index.ts';
import { linkFile } from '../system.ts';
import { type Files, NPM, write } from './projects.ts';

/** A project with a policy about AI in its own words. The answers of an assistant are made up here. */

const WELCOME = '# AI\n\nHelp from AI tools is welcome when a person has read every line.\n';
const BAN = '# AI\n\nWe do not accept contributions written with AI.\nPlease respect this.\n';
const BAN_LINE = 'We do not accept contributions written with AI.';

const guideline = (value: string, source: unknown = null): Record<string, unknown> => ({
  setting: 'guidelines',
  value,
  reason: 'It asks for a person who reads every line.',
  source,
});
const answer = (ai_ban: unknown, ...proposals: unknown[]): unknown => ({ proposals, questions: [], ai_ban });
const guidelines = (draft: PolicyDraft): string[] => (draft.guidelines ?? []).map(({ value }) => value);
const aboutFiles = (decisions: Decision[]): [string, string, string][] =>
  decisions.map(({ setting, value, by }) => [setting, value, by]);
const whyBanDropped = ({ dropped }: CheckedDraft): string =>
  dropped.find(({ what }) => what === 'ai_ban')?.why ?? 'not dropped';

/** A yes to every decision, and what the policy then says. */
async function guidelinesAfterYes(draft: PolicyDraft, decisions: Decision[]): Promise<string[]> {
  let result = draft;
  for (const decision of decisions) {
    const accepted = accept(result, decision);
    assert.ok(accepted.ok, JSON.stringify(accepted));
    result = accepted.draft;
  }
  const parsed = await parsePolicy(policyFile(result));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.policy.guidelines;
}

test('without a written AI policy nothing is asked, and the prompt says that there is none', (t) => {
  const root = write(t, NPM);
  const found = survey(root);
  assert.ok(!found.documents.some(({ kind }) => kind === 'ai_policy'));
  assert.deepEqual(foundDecisions(found, manualDefaults(found)), []);
  assert.match(draftPrompt(found), /No such file was found, so set ai_ban to null/);
  const checked = checkDraft(answer(null, guideline('CONTRIBUTING.md')), root);
  assert.deepEqual([checked.decisions, checked.dropped], [[], []]);
  const invented = checkDraft(answer({ path: 'AI_POLICY.md', line: 3, quote: BAN_LINE }), root);
  assert.deepEqual(invented.decisions, []);
  assert.match(whyBanDropped(invented), /AI_POLICY\.md does not exist/);
});

for (const place of PROSE_FILES)
  test(`${place} is found and becomes a question, never a silent guideline`, async (t) => {
    const root = write(t, { ...NPM, [place]: WELCOME });
    const found = survey(root);
    assert.deepEqual(
      found.documents.filter(({ kind }) => kind === 'ai_policy'),
      [{ path: place, kind: 'ai_policy' }],
    );
    const draft = manualDefaults(found);
    assert.deepEqual(guidelines(draft), ['CONTRIBUTING.md']);

    const byHand = foundDecisions(found, draft);
    assert.deepEqual(aboutFiles(byHand), [['guidelines', place, 'files']]);
    assert.deepEqual(byHand[0]!.now, ['CONTRIBUTING.md']);
    assert.match(byHand[0]!.question, /both hold together.*\?$/);
    assert.match(byHand[0]!.reason ?? '', /cannot tell a ban from a welcome.*no work starts/);
    assert.deepEqual(await guidelinesAfterYes(draft, byHand), ['CONTRIBUTING.md', place]);

    const source = { path: place, line: 3, quote: 'Help from AI tools is welcome' };
    const checked = checkDraft(answer(null, guideline(place, source)), root);
    assert.deepEqual(guidelines(checked.draft), []);
    assert.deepEqual(aboutFiles(checked.decisions), [['guidelines', place, 'assistant']]);
    assert.deepEqual(checked.decisions[0]!.source, source);
    assert.match(
      checked.decisions[0]!.reason ?? '',
      /no work starts.*Your assistant says: It asks for a person/,
    );
    assert.deepEqual(await guidelinesAfterYes(checked.draft, checked.decisions), [place]);
  });

test('the question goes away with a yes and only then', (t) => {
  const found = survey(write(t, { ...NPM, 'AI_POLICY.md': WELCOME }));
  const draft = manualDefaults(found);
  const [decision] = foundDecisions(found, draft);
  assert.equal(foundDecisions(found, draft).length, 1);
  const accepted = accept(draft, decision!);
  assert.ok(accepted.ok);
  assert.equal(accepted.draft.guidelines?.at(-1)?.by, 'maintainer');
  assert.deepEqual(foundDecisions(found, accepted.draft), []);
});

test('the prompt tells the assistant to read the file and to report a ban with its place', (t) => {
  const prompt = draftPrompt(survey(write(t, { ...NPM, '.github/AI_POLICY.md': BAN })));
  assert.match(prompt, /written for people: \.github\/AI_POLICY\.md\. Read it before anything else/);
  assert.match(prompt, /If it forbids .* do not propose the file .* ai_ban: the path, the line number/);
  assert.ok(!prompt.includes('No such file was found'));
  assert.ok(!prompt.includes(BAN_LINE), 'the text of the project does not become part of the instructions');
});

test('a ban is shown with its line, also when the assistant proposes the file as well', (t) => {
  const root = write(t, { ...NPM, 'AI_POLICY.md': BAN });
  const ban = { path: './AI_POLICY.md', line: 1, quote: BAN_LINE };
  for (const proposals of [[], [guideline('AI_POLICY.md')]]) {
    const checked = checkDraft(answer(ban, ...proposals), root);
    assert.deepEqual(guidelines(checked.draft), []);
    assert.deepEqual(aboutFiles(checked.decisions), [['guidelines', 'AI_POLICY.md', 'assistant']]);
    const [{ reason, source }] = checked.decisions as [Decision];
    assert.deepEqual(source, { path: 'AI_POLICY.md', line: 3, quote: BAN_LINE });
    assert.match(reason ?? '', /reads this line as a ban/);
    assert.ok(!reason?.includes('Your assistant says'));
  }
});

test('a ban that is not in the file is dropped, and the question stays without it', (t) => {
  const root = write(t, { ...NPM, 'AI_POLICY.md': WELCOME, '.env': `${BAN_LINE}\n`, 'docs/ai.md': BAN });
  const hidden = `We do not accept${String.fromCodePoint(0xe0041)} contributions`;
  for (const [ban, why] of [
    [{ path: 'AI_POLICY.md', line: 3, quote: BAN_LINE }, /quote is not in AI_POLICY\.md/],
    [{ path: 'docs/ai.md', line: 3, quote: BAN_LINE }, /docs\/ai\.md is not one of the files/],
    [{ path: '.env', line: 1, quote: BAN_LINE }, /may hold secrets/],
    [{ path: '../AI_POLICY.md', line: 3, quote: BAN_LINE }, /not a file of this project/],
    [{ path: 'AI_POLICY.md', line: 3, quote: hidden }, /nobody can see/],
    [{ path: 'AI_POLICY.md', quote: BAN_LINE }, /agreed form/],
    ['It forbids everything.', /agreed form/],
    [true, /agreed form/],
  ] as [unknown, RegExp][]) {
    const checked = checkDraft(answer(ban), root);
    assert.match(whyBanDropped(checked), why);
    assert.deepEqual(aboutFiles(checked.decisions), [['guidelines', 'AI_POLICY.md', 'files']]);
    assert.equal(checked.decisions[0]!.source, null);
    assert.ok(!checked.decisions[0]!.reason?.includes('reads this line as a ban'));
  }
});

test('an answer that says nothing about the file still leads to the question', (t) => {
  const root = write(t, { ...NPM, 'AI_POLICY.md': BAN });
  for (const said of [{ proposals: [], questions: [] }, answer(null), null, 'nothing']) {
    const checked = checkDraft(said, root);
    assert.deepEqual(aboutFiles(checked.decisions), [['guidelines', 'AI_POLICY.md', 'files']]);
    assert.equal(whyBanDropped(checked), 'not dropped');
  }
});

test('the same name in another folder is an ordinary file', (t) => {
  const root = write(t, { ...NPM, 'docs/AI_POLICY.md': BAN, 'packages/a/.github/AI_POLICY.md': BAN });
  const found = survey(root);
  assert.ok(!found.documents.some(({ kind }) => kind === 'ai_policy'));
  assert.deepEqual(foundDecisions(found, manualDefaults(found)), []);
  assert.match(draftPrompt(found), /No such file was found/);
  const checked = checkDraft(answer(null, guideline('docs/AI_POLICY.md')), root);
  assert.deepEqual(guidelines(checked.draft), ['docs/AI_POLICY.md']);
  assert.deepEqual(checked.decisions, []);
});

test('a link or a folder with this name is not a written policy', (t) => {
  const root = write(t, { ...NPM, 'other.md': WELCOME });
  linkFile(t, 'other.md', path.join(root, 'AI_POLICY.md'));
  mkdirSync(path.join(root, '.github/AI_POLICY.md'));
  assert.ok(!survey(root).documents.some(({ kind }) => kind === 'ai_policy'));
  const checked = checkDraft(answer(null, guideline('AI_POLICY.md')), root);
  assert.deepEqual([checked.draft, checked.decisions], [{}, []]);
});

test('two written policies are two questions, and a ban belongs to the file that holds it', async (t) => {
  const root = write(t, { ...NPM, 'AI_POLICY.md': WELCOME, '.github/AI_POLICY.md': BAN });
  const found = survey(root);
  const draft = manualDefaults(found);
  const byHand = foundDecisions(found, draft);
  assert.deepEqual(aboutFiles(byHand), [
    ['guidelines', 'AI_POLICY.md', 'files'],
    ['guidelines', '.github/AI_POLICY.md', 'files'],
  ]);
  assert.deepEqual(await guidelinesAfterYes(draft, byHand), ['CONTRIBUTING.md', ...PROSE_FILES]);
  const ban = { path: '.github/AI_POLICY.md', line: 3, quote: BAN_LINE };
  const { decisions } = checkDraft(answer(ban, guideline('AI_POLICY.md')), root);
  assert.deepEqual(
    decisions.map(({ value, source }) => [value, source?.path]),
    [
      ['AI_POLICY.md', undefined],
      ['.github/AI_POLICY.md', '.github/AI_POLICY.md'],
    ],
  );
  assert.match(decisions[1]!.reason ?? '', /reads this line as a ban/);
});

test('ten other guidelines leave room for a yes, and what had to go is listed', async (t) => {
  const names = Array.from({ length: 10 }, (_, index) => `docs/rule-${index}.md`);
  const files: Files = { ...NPM, 'AI_POLICY.md': WELCOME };
  for (const name of names) files[name] = 'One rule.\n';
  const checked = checkDraft(answer(null, ...names.map((name) => guideline(name))), write(t, files));
  assert.deepEqual(guidelines(checked.draft), names.slice(0, 9));
  assert.deepEqual(
    checked.dropped.map(({ value, why }) => [value, why]),
    [['docs/rule-9.md', 'the last place is kept for your written AI policy']],
  );
  assert.deepEqual(await guidelinesAfterYes(checked.draft, checked.decisions), [
    ...names.slice(0, 9),
    'AI_POLICY.md',
  ]);
});
