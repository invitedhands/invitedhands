import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as protocol from '@invitedhands/protocol';
import * as record from '@invitedhands/protocol/record';
import type { z } from 'zod';
import { Person, World } from './cli/helpers.ts';

/**
 * The service changes at once for everybody, and a program only days later. So one word or one field that came later
 * must not stop a program that is a little older. This looks at everything that the program reads from the service, and
 * finds each place where something new would stop it. Whoever adds such a place makes it readable, or says here why
 * the program has to stop.
 */

/** Read as a whole or not at all, because it is signed or has a fingerprint, or because it goes to somebody's AI. */
const WHOLE = new Map<unknown, string>([
  [protocol.TaskEnvelopeSchema, 'it says what a volunteer agreed to'],
  [protocol.ChangesetSchema, 'nobody signs, reviews or sends a change that they can read only in part'],
  [protocol.TestRunSchema, 'it comes out of a signed statement'],
  [protocol.FindingSchema, 'it comes out of a signed statement'],
  [protocol.EnvelopeSchema, 'it is the signature'],
  [protocol.BoardEnvelopeSchema, 'it is the signature'],
  [protocol.RepoRefSchema, 'it is a name with two parts'],
]);

/** Here a program stops, and only with the one thing that it asked for. */
const STOPS: [why: string, places: string[]][] = [
  [
    'the job is given back at once, and the person reads that this version is too old for it',
    [
      'ClaimResponse.work.lease.role: one more word',
      'ClaimResponse.work.earlier.proposed[]: one more field',
      'ClaimResponse.work.earlier.proposed[].step: one more word',
      'ClaimResponse.work.earlier.proposed[].why: one more word',
    ],
  ],
  [
    'nobody sends a change that this version understands only in part',
    [
      'OpeningAnswer.opening.task.type: one more word',
      'OpeningAnswer.opening.task.state: one more word',
      'OpeningAnswer.opening.task.checks[].status: one more word',
      'ReleaseResponse.authorization: one more field',
      'ReleaseResponse.authorization.signatures[]: one more field',
    ],
  ],
  [
    'in the list of own changes, one line says so instead of the state',
    [
      'TaskStatus.type: one more word',
      'TaskStatus.state: one more word',
      'TaskStatus.checks[].status: one more word',
    ],
  ],
  [
    'it is the answer about one project that somebody added. In the list of all projects, only this one is left out',
    [
      'RepoEntry.test_profile: one more word',
      'RepoEntry.submission_mode: one more word',
      'RepoEntry.condition: one more field',
      'RepoEntry.condition.status: one more word',
      'RepoEntry.condition.when_no_work_is_available: one more word',
    ],
  ],
  [
    'it is the one page or proof that was asked for, and nothing else depends on it',
    [
      'EntryAnswer.proof.entry: one more field',
      'PlanAnswer.state: one more word',
      'Preview.schema: one more word',
      'Preview.statements[]: one more field',
      'Preview.statements[].role: one more word',
      'Preview.statements[].verdict: one more word',
    ],
  ],
  ['a third kind of person would need other rules everywhere', ['Device.standing: one more word']],
];

type Kind = { _zod: { def: Record<string, unknown> & { type: string } } };

/** Every place where a word or a field that came later is an error. */
function* places(schema: Kind, path: string): Generator<string> {
  if (WHOLE.has(schema)) return;
  const { def } = schema._zod;
  const inner = (def.innerType ?? def.element) as Kind | undefined;
  if (def.type === 'object') {
    const others = def.catchall as Kind | undefined;
    if (others?._zod.def.type === 'never') yield `${path}: one more field`;
    for (const [name, one] of Object.entries(def.shape as Record<string, Kind>))
      yield* places(one, `${path}.${name}`);
  } else if (def.type === 'enum' || def.type === 'literal') yield `${path}: one more word`;
  else if (def.type === 'array') yield* places(inner!, `${path}[]`);
  else if (def.type === 'union') for (const one of def.options as Kind[]) yield* places(one, path);
  else if (def.type === 'record') yield* places(def.valueType as Kind, `${path}{}`);
  // What is read in a second step is made for something new, see `later.ts`. `catch` has a word for it.
  else if (def.type !== 'pipe' && def.type !== 'catch' && inner) yield* places(inner, path);
}

/** Everything that the client reads, by the names in its source. */
const CLIENT = readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8');
const answers = [...new Set(CLIENT.match(/(?<!type(?:of)? )\b[A-Z]\w+Schema\b/g))].map((name) => {
  const schema = Object.entries({ ...protocol, ...record }).find(([other]) => other === name)?.[1];
  assert.ok(schema, `${name} is a part of the protocol`);
  return [name.replace('Schema', ''), schema as unknown as z.ZodType] as const;
});

test('one more word or field in an answer of the service stops no program, or somebody said why', () => {
  assert.ok(answers.length > 10, 'control: the answers were found');
  const found = answers.flatMap(([name, schema]) => [...places(schema as unknown as Kind, name)]);
  assert.deepEqual(found.toSorted(), STOPS.flatMap(([, places]) => places).toSorted());
});

test('a job with something that came later goes back at once, and somebody else gets it', async (t) => {
  const world = await World.create();
  const older = new Person(t, 'mona', {
    fetch: async (input, init) => {
      const answer = await world.fetch(input, init);
      if (!String(input instanceof Request ? input.url : input).endsWith('/v1/claims')) return answer;
      const given = (await answer.json()) as protocol.ClaimResponse;
      if (given.work) Object.assign(given.work.task.policy.quality, { newer_setting: true });
      return Response.json(given, answer);
    },
  });
  await (await older.join(world)).run(['projects', 'register', 'acme/widgets']);
  const work = ['work', '--role', 'implementer'];
  const { code, text } = await older.run(work);
  assert.equal(code, 6);
  assert.match(text, /this version of the program is too old\. It was given back/);
  assert.equal(older.runs.length, 0);
  const newer = await new Person(t, 'grace', { fetch: world.fetch }).join(world);
  assert.match((await newer.run(work, [[/Do this job now/, 'no']])).text, /One job is offered to you/);
});
