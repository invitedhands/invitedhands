#!/usr/bin/env node
/** FAKE. Stands in for Codex and OpenCode, which are switched off, so all it can do is state a version. */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.length > 0) {
  const call = { args, env: process.env, cwd: process.cwd(), pids: [process.pid] };
  fs.appendFileSync(path.join(import.meta.dirname, 'calls.jsonl'), `${JSON.stringify(call)}\n`);
  console.log('fake-tool 9.9.9');
}
