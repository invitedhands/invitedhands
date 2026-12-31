import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import { PolicySchema, readYaml } from '../src/index.ts';

/**
 * `frozen/shape.json` is what version 1 accepted when it was published, without the descriptions. It is never edited.
 * Whatever a file could say then, it can say for ever: later versions of this program may only accept more.
 */

interface Shape {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  default?: unknown;
  pattern?: string;
  properties?: Record<string, Shape>;
  required?: string[];
  items?: Shape;
  anyOf?: Shape[];
  [limit: string]: unknown;
}

const folder = new URL('frozen/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, folder), 'utf8');
const SMALLEST = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems'];
const LARGEST = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems'];
const now = (): Shape => z.toJSONSchema(PolicySchema, { io: 'input' }) as Shape;
const allowed = (shape: Shape): unknown[] | null =>
  shape.enum ?? (shape.const === undefined ? null : [shape.const]);

/** What a file could say before and cannot say any more, or what would mean something else. */
function lost(before: Shape, after: Shape | undefined, at = 'the file'): string[] {
  if (!after) return [`${at} is gone`];
  if (after.anyOf) {
    const each = after.anyOf.map((one) => lost(before, { default: after.default, ...one }, at));
    return each.find((problems) => problems.length === 0) ?? each[0] ?? [`${at} accepts nothing`];
  }
  const problems: string[] = [];
  const say = (what: string): number => problems.push(`${at}: ${what}`);
  if (before.type !== after.type) say(`was ${before.type} and is ${after.type}`);
  if (JSON.stringify(before.default) !== JSON.stringify(after.default))
    say('leaving it out means something else');
  // Nobody can compare two patterns by a rule, so a wider one needs somebody to look and a line here.
  if (after.pattern !== undefined && after.pattern !== before.pattern) say('has another pattern');
  for (const name of SMALLEST) {
    const limit = after[name];
    if (typeof limit === 'number' && !(Number(before[name]) >= limit)) say(`${name} is higher`);
  }
  for (const name of LARGEST) {
    const limit = after[name];
    if (typeof limit === 'number' && !(Number(before[name]) <= limit)) say(`${name} is lower`);
  }
  const values = allowed(after);
  if (values && !(allowed(before) ?? [undefined]).every((value) => values.includes(value)))
    say('accepts fewer values');
  for (const name of after.required ?? []) if (!before.required?.includes(name)) say(`${name} is needed now`);
  for (const [name, shape] of Object.entries(before.properties ?? {}))
    problems.push(...lost(shape, after.properties?.[name], at === 'the file' ? name : `${at}.${name}`));
  if (before.items) problems.push(...lost(before.items, after.items, `each of ${at}`));
  return problems;
}

/** Every setting by its whole name, such as `tasks.types`. */
function settings(shape: Shape, at = ''): string[] {
  return Object.entries(shape.properties ?? {}).flatMap(([name, inner]) => [
    at + name,
    ...settings(inner, `${at}${name}.`),
  ]);
}
function used(value: unknown, at = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([name, inner]) => [at + name, ...used(inner, `${at}${name}.`)]);
}

test('whatever a file could say when version 1 was published, it can say today', () => {
  assert.deepEqual(lost(JSON.parse(read('shape.json')), now()), []);
});

test('each setting stands in a frozen sample, so a new one brings its own', () => {
  const samples = readdirSync(folder)
    .filter((name) => name.endsWith('.yml'))
    .flatMap((name) => {
      const file = readYaml(read(name));
      return file.ok ? used(file.value) : [];
    });
  assert.deepEqual(
    settings(now()).filter((name) => !samples.includes(name)),
    [],
  );
});

test('the comparison sees every way in which the format could become narrower', () => {
  const before = (): Shape => JSON.parse(read('shape.json'));
  const narrower: [string, (shape: Record<string, Shape>) => unknown][] = [
    ['watch is gone', (all) => delete all.watch],
    ['tasks.max_active: maximum is lower', (all) => (all.tasks!.properties!.max_active!.maximum = 1)],
    ['changes.max_files: minimum is higher', (all) => (all.changes!.properties!.max_files!.minimum = 2)],
    ['cra: was boolean and is string', (all) => (all.cra = { type: 'string' })],
    ['tasks: types is needed now', (all) => (all.tasks!.required = ['types'])],
    ['each of tasks.types: accepts fewer values', (all) => all.tasks!.properties!.types!.items!.enum!.pop()],
    [
      'submission.mode: leaving it out means something else',
      (all) => (all.submission!.properties!.mode!.default = 'verified_only'),
    ],
    ['enabled: accepts fewer values', (all) => (all.enabled!.const = true)],
    ['each of guidelines: maxLength is lower', (all) => (all.guidelines!.items!.maxLength = 20)],
    ['each of guidelines: has another pattern', (all) => (all.guidelines!.items!.pattern = '^a$')],
  ];
  for (const [problem, change] of narrower) {
    const after = before();
    change(after.properties!);
    assert.deepEqual(lost(before(), after), [problem]);
  }
  const more = before();
  more.properties!.new_one = { type: 'boolean' };
  more.properties!.cra = { anyOf: [{ type: 'object' }, { type: 'boolean' }] };
  more.properties!.tasks!.properties!.max_active!.maximum = 1000;
  more.properties!.tasks!.properties!.types!.items!.enum!.push('translation');
  assert.deepEqual(lost(before(), more), []);
});
