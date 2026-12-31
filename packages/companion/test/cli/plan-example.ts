import { type Plan, PlanSchema, type Policy, PolicySchema, URI } from '@invitedhands/protocol';
import { parse } from 'yaml';

/** A split of made-up work into three parts for volunteers and one for the maintainer. */

type Raw = (typeof PlanSchema)['_input'];

export const RAW: Raw = {
  schema: URI.plan,
  goal: 'The queue keeps its order when many programs use it.',
  summary: 'First the form of an entry, then reading and writing side by side, then one test of the whole.',
  parts: [
    {
      ...{ id: 'entry', title: 'Give every entry a number', type: 'improvement', by: 'volunteer', after: [] },
      goal: 'An entry knows its place, so that others can sort by it.',
      decisions: ['The number is called `seq` and starts at 1.'],
      acceptance_criteria: ['Every new entry has the next number.'],
      touches: ['entry.go', 'entry_test.go'],
    },
    {
      ...{ id: 'read', title: 'Read in order', type: 'improvement', by: 'volunteer', after: ['entry'] },
      goal: 'Readers get the lowest number first.',
      decisions: [],
      acceptance_criteria: ['A reader gets the entries sorted by `seq`.'],
      touches: ['read.go', 'read_test.go'],
    },
    {
      ...{
        id: 'module',
        title: 'Allow the new version of Go',
        type: 'improvement',
        by: 'maintainer',
        after: ['entry'],
      },
      goal: 'The new sorting needs it.',
      decisions: [],
      acceptance_criteria: ['The module names version 1.26.'],
      touches: ['go.mod'],
    },
    {
      ...{ id: 'whole', title: 'Show that the parts fit together', type: 'tests', by: 'volunteer' },
      after: ['read', 'module'],
      goal: 'Nobody has seen the parts work together yet.',
      decisions: [],
      acceptance_criteria: ['One test writes and reads from four programs at once.'],
      touches: ['queue_test.go'],
    },
  ],
};

export const examplePlan = (): Plan => PlanSchema.parse(structuredClone(RAW));

export const SETUP = `version: 1
enabled: true
tasks:
  # Everything small is welcome.
  types: [improvement, tests, documentation]
quality:
  test_profile: custom
test_plan:
  image: docker.io/library/golang:1.25@sha256:${'0'.repeat(64)}
  tests: [go test ./...]
submission:
  mode: verified_only # really send it
`;

export const examplePolicy = (over: Partial<Policy['tasks']> = {}): Policy => {
  const policy = PolicySchema.parse(parse(SETUP));
  return { ...policy, tasks: { ...policy.tasks, ...over } };
};
