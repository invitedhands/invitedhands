// Writes the public JSON Schemas from the same definitions the software validates with. `--check` only compares.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import * as protocol from '../packages/protocol/src/index.ts';

const schemas = {
  'ai-contributions.v1': [
    'Contribution policy (.github/ai-contributions.yml), version 1',
    protocol.PolicySchema,
    'input',
  ],
  'task.v1': ['Task envelope', protocol.TaskEnvelopeSchema, 'output'],
  'candidate.v1': ['Candidate change', protocol.ChangesetSchema, 'output'],
  'attestation.v1': ['Attestation (in-toto Statement)', protocol.StatementSchema, 'output'],
  'release.v1': ['Release authorization', protocol.ReleaseSchema, 'output'],
  'evidence.v1': ['Evidence bundle', protocol.EvidenceFieldsSchema, 'output'],
};

const check = process.argv.includes('--check');
const stale = [];
mkdirSync('schemas', { recursive: true });
for (const [name, [title, schema, io]] of Object.entries(schemas)) {
  const body = z.toJSONSchema(schema, { io, unrepresentable: 'any', target: 'draft-2020-12' });
  // Other tools may keep their own settings in the policy file under names that start with "x-".
  if (schema === protocol.PolicySchema) body.patternProperties = { '^x-': true };
  const document = {
    $schema: body.$schema,
    $id: `urn:invitedhands:schema:${name}`,
    title,
    description:
      'Generated from packages/protocol. The software also enforces rules JSON Schema cannot express, such as path safety and rules that relate two fields.',
    ...body,
  };
  const text = `${JSON.stringify(document, null, 2)}\n`;
  const file = `schemas/${name}.schema.json`;
  if (check) {
    let current = '';
    try {
      current = readFileSync(file, 'utf8');
    } catch {}
    if (current !== text) stale.push(file);
  } else writeFileSync(file, text);
}
if (stale.length > 0) {
  console.error(`out of date: ${stale.join(', ')}. Run: npm run schemas`);
  process.exitCode = 1;
}
