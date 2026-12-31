import type { Folder } from '../discovery/folder.ts';
import { ProjectFiles } from '../draft/files.ts';
import { readYaml } from '../draft/workflows.ts';

/**
 * Some workflows run what strangers wrote with the rights, or on the computers, of the project. That is no mistake of
 * ours, but we bring more strangers. So it is said, and it stops nothing.
 */

const ADVICE = 'https://docs.github.com/en/actions/reference/security/secure-use';
/** These may use the secrets of the project, also when a stranger caused them. */
const WITH_RIGHTS = ['pull_request_target', 'workflow_run', 'issue_comment'];
const EXPRESSION = /\$\{\{\s*([^{}]*?)\s*\}\}/g;
/** Names of the project's own code. Everything else could be the change. */
const OWN_CODE =
  /^github\.(?:repository|sha|ref|ref_name|base_ref|event\.repository\.default_branch|event\.pull_request\.base\.(?:sha|ref))$/;
const OF_THE_CHANGE =
  /github\.head_ref|pull_request\.(?:head|number|merge)|workflow_run\.head|refs\/pull\/|github\.event\.(?:issue\.)?number/;
const FETCHES = /\bgit\s+(?:fetch|checkout|switch|clone|pull|merge|apply|am)\b/;

export type Data = { readonly [key: string]: unknown };
export const data = (value: unknown): Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data) : {};
export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);

export function riskyWorkflows(folder: Folder): string[] {
  const files = new ProjectFiles(folder);
  const found: string[] = [];
  const unread: string[] = [];
  for (const file of files.walk().files.filter(isWorkflow)) {
    const text = files.text(file);
    const danger = text === null ? null : dangerIn(readWorkflow(text));
    if (danger) found.push(`${file} ${danger} See ${ADVICE}`);
    if (text === null) unread.push(file);
  }
  const more = unread.length - 1;
  if (more >= 0)
    found.push(
      `${unread[0]}${more > 0 ? ` and ${more} more` : ''} could not be read. So nobody looked whether the code of a stranger can run there with the rights of your project. See ${ADVICE}`,
    );
  return found;
}

/** Empty when it cannot be understood. GitHub does not start such a file either. */
export const readWorkflow = (text: string): Data => data(readYaml(text)?.values());

export const isWorkflow = (path: string): boolean => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path);

/** The events that start it. */
export function startsOf({ on }: Data): string[] {
  if (on === undefined || on === null) return [];
  return (typeof on === 'object' && !Array.isArray(on) ? Object.keys(on) : list(on)).map(String);
}

function dangerIn(workflow: Data): string | null {
  const starts = startsOf(workflow);
  const jobs = Object.values(data(workflow.jobs)).map(data);
  const trusted = starts.find((name) => WITH_RIGHTS.includes(name));
  if (trusted && jobs.some((job) => fetchesTheChange(job, workflow.env)))
    return `starts on ${trusted} and seems to fetch the change. Then the code of a stranger runs with the rights of your project.`;
  if (starts.some((name) => name.startsWith('pull_request')) && jobs.some(onOwnComputer))
    return 'runs pull requests on a computer of your own (self-hosted). Then the code of a stranger runs there.';
  return null;
}

function onOwnComputer(job: Data): boolean {
  const where = job['runs-on'];
  const names = list(data(where).labels ?? where).map(String);
  const chosen = names.some((name) => name.includes('matrix.')) ? JSON.stringify(job.strategy ?? '') : '';
  return names.includes('self-hosted') || chosen.includes('"self-hosted"');
}

const fetchesTheChange = (job: Data, env: unknown): boolean =>
  list(job.steps)
    .map(data)
    .some((step) => {
      const { ref, repository } = data(step.with);
      const expressions = [...`${ref ?? ''} ${repository ?? ''}`.matchAll(EXPRESSION)].map(
        ([, name]) => name!,
      );
      const run = String(step.run ?? '');
      // GitHub advises to pass such values through a variable.
      const seen = JSON.stringify([run, step.env, job.env, env]);
      return (
        expressions.some((name) => !OWN_CODE.test(name)) ||
        /\bgh pr checkout\b/.test(run) ||
        (FETCHES.test(run) && OF_THE_CHANGE.test(seen))
      );
    });
