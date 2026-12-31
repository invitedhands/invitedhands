import type { Condition, Interpretation, SourceAdapter } from '../contract.ts';
import { textProblem } from '../text.ts';

/** Vouch lists (github.com/mitchellh/vouch): who may take part in a project, and who may not. A guard only. */

const FILES = ['VOUCHED.td', '.github/VOUCHED.td'];
const HANDLE = /^(?:([a-z0-9-]{1,40}):)?([a-z0-9_.[\]-]{1,100})$/;

function parse(path: string, text: string): Condition | string {
  const problem = textProblem(text);
  if (problem) return `${path} ${problem}`;
  const denied: string[] = [];
  const vouched: string[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const handle = line.split(/[ \t]/, 1)[0]!.toLowerCase();
    const minus = handle.startsWith('-');
    const parts = HANDLE.exec(minus ? handle.slice(1) : handle);
    if (!parts) return `${path} line ${index + 1} is not a handle`;
    // An entry without a platform could be anyone's, and this repository is on GitHub.
    if (parts[1] !== undefined && parts[1] !== 'github') continue;
    (minus ? denied : vouched).push(parts[2]!);
  }
  return { kind: 'contributor', denied, vouched };
}

export const vouch: SourceAdapter = {
  id: 'vouch',
  repo_files: FILES,
  interpretRepository(files): Interpretation {
    const conditions: Condition[] = [];
    // Upstream reads only the first file. A denouncement in the other one still tells us something, so read both.
    for (const path of FILES) {
      const text = files[path] ?? null;
      if (text === null) continue;
      const result = parse(path, text);
      if (typeof result === 'string') {
        return {
          kind: 'forbids',
          reason: `${result}, so nobody can tell who is blocked. Correct the list to continue.`,
        };
      }
      conditions.push(result);
    }
    if (conditions.length === 0) return { kind: 'absent' };
    return { kind: 'restricts', limits: {}, conditions };
  },
};
