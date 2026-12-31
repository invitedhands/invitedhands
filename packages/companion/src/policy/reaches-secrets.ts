import { type Data, data, list, readWorkflow, startsOf } from './workflows.ts';

/** How a workflow could get at a secret of the project, or at more than its code. */
export type WayToSecrets =
  | 'unreadable'
  | 'its_start'
  | 'names_secrets'
  | 'permissions'
  | 'environment'
  | 'workflow_of_others'
  | 'computer'
  | 'files_of_others';

const MOST_LETTERS = 256 * 1024;

/**
 * Empty only when ordinary code can see that the workflow does nothing but read the code of the project. Everything
 * that cannot be read or is not known is on the list.
 */
export function waysToSecrets(text: string | null): WayToSecrets[] {
  if (text === null || text.length > MOST_LETTERS) return ['unreadable'];
  const workflow = readWorkflow(text);
  const jobs = Object.values(data(workflow.jobs)).map(data);
  const starts = startsOf(workflow);
  if (jobs.length === 0 || starts.length === 0) return ['unreadable'];
  const ways: Record<Exclude<WayToSecrets, 'unreadable'>, boolean> = {
    its_start: starts.some((name) => WITH_SECRETS.has(name)),
    names_secrets: mentionsSecrets(text) || namesSecrets(workflow),
    permissions: !jobs.every((job) => onlyReads(job.permissions ?? workflow.permissions)),
    environment: jobs.some((job) => job.environment !== undefined),
    workflow_of_others: jobs.some(({ uses }) => uses !== undefined && !OWN_WORKFLOW.test(String(uses))),
    computer: !jobs.every((job) => job.uses !== undefined || onGitHubsComputer(job)),
    files_of_others: jobs.some(takesFilesOfOthers),
  };
  return (Object.keys(ways) as (keyof typeof ways)[]).filter((way) => ways[way]);
}

const OWN_WORKFLOW = /^\.\/\.github\/workflows\/[^/@]+$/;

/** These have the secrets of the project, or can continue what a test run left behind. */
const WITH_SECRETS = new Set([
  ...['pull_request_target', 'workflow_run', 'create', 'deployment', 'deployment_status'],
  ...['status', 'check_run', 'check_suite'],
]);

/** Also in a name that is put together, or in a part that a parser reads in another way. A comment is no use of it. */
const mentionsSecrets = (text: string): boolean =>
  text.split('\n').some((line) => /secrets/i.test(line) && (!/^\s*#/.test(line) || line.includes('${{')));

/** As GitHub reads it. In quotes, a letter can be written as a number, and a word can go on in the next line. */
function namesSecrets(workflow: Data): boolean {
  try {
    return /secrets/i.test(JSON.stringify(workflow));
  } catch {
    // A part that contains itself.
    return true;
  }
}

function onlyReads(permissions: unknown): boolean {
  if (typeof permissions !== 'object' || permissions === null || Array.isArray(permissions)) return false;
  return Object.entries(permissions).every(
    ([name, right]) => right === 'none' || (name === 'contents' && right === 'read'),
  );
}

/** docs.github.com, "GitHub-hosted runners reference". Larger ones have names that anybody can choose. */
const GITHUBS =
  /^(?:ubuntu|windows|macos)-(?:latest|slim|\d{2,4}(?:\.\d{2})?)(?:-(?:arm|intel|large|xlarge|vs\d{4}))?$/;

function onGitHubsComputer(job: Data): boolean {
  const where = job['runs-on'];
  const names = list(where);
  if (names.length !== 1 || typeof names[0] !== 'string') return false;
  const from = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/.exec(names[0])?.[1];
  if (!from) return GITHUBS.test(names[0]);
  // The names may stand in a matrix, as long as they are written out there.
  const matrix = data(data(job.strategy).matrix);
  const more = list(matrix.include ?? []);
  if (!more.every((one) => typeof one === 'object' && one !== null)) return false;
  // For GitHub, `matrix.os` is also `OS`.
  const called = (names: Data): unknown[] =>
    Object.entries(names).flatMap(([name, value]) =>
      name.toLowerCase() === from.toLowerCase() ? list(value) : [],
    );
  const chosen = [matrix, ...more.map(data)].flatMap(called);
  return chosen.length > 0 && chosen.every((name) => typeof name === 'string' && GITHUBS.test(name));
}

const takesFilesOfOthers = (job: Data): boolean =>
  list(job.steps ?? [])
    .map(data)
    .some(({ uses, run, with: options }) => {
      const action = String(uses ?? '');
      if (/\bgh run download\b|actions\/(?:artifacts|runs)\b/.test(String(run ?? ''))) return true;
      if (!/download[-_]?artifact/i.test(action)) return false;
      return !/^actions\/download-artifact@/.test(action) || data(options)['run-id'] !== undefined;
    });
