import { PLATFORM_LIMITS, type Policy, type Predicate, type Role, utf8 } from '@invitedhands/protocol';

/** Policies for measuring, and the answers they ask for. Needs nothing from Node, so workerd can load it as well. */

export const LARGE_POLICY = `version: 1
enabled: true
tasks: {types: [documentation], max_active: 3}
changes: {max_diff_lines: 1000, max_files: 20}
submission: {mode: verified_only, max_pull_requests_per_week: 10}
quality: {test_profile: node-test}
`;

/** For a project with thousands of people. */
export const BUSY_POLICY = LARGE_POLICY.replace('max_active: 3', 'max_active: 50').replace(
  'per_week: 10',
  'per_week: 100, max_open_pull_requests: 50',
);

const list = (count: number, text: (index: number) => string): string =>
  Array.from({ length: count }, (_, i) => `    - ${text(i)}\n`).join('');

/** As large as the file may be: every list is full, and the instructions take the rest. */
export const LARGEST_POLICY = (() => {
  const fixed = `${LARGE_POLICY.replace('node-test', 'custom')}review_checklist:
  correctness:
${list(20, (i) => `Rule ${i} for correctness holds for every function that this change touches or calls.`)}  security:
${list(20, (i) => `Rule ${i} for security holds for every input that this change reads from outside.`)}test_plan:
  image: docker.io/library/debian:12@sha256:${'1'.repeat(64)}
  prepare:
${list(5, (i) => `sh tools/prepare-${i}.sh --offline=false --retries 3`)}  tests:
${list(10, (i) => `node tools/run-tests.mjs --group ${i} --reporter dot packages/group-${i}`)}  checks:
${list(10, (i) => `python tools/check_${i}.py --strict --config lint/rules-${i}.toml src docs`)}instructions:
`;
  const line = '    Write short sentences, "quote" names, and explain every number.\n';
  const kinds = ['general', 'bugfix', 'tests', 'documentation', 'improvement', 'reviews'];
  let text = fixed;
  for (const kind of kinds) {
    const head = `  ${kind}: |\n`;
    const room = PLATFORM_LIMITS.policyBytes - utf8.encode(text + head).length;
    const lines = Math.min(Math.floor(3900 / (line.length - 4)), Math.floor(room / line.length));
    if (lines > 0) text += head + line.repeat(lines);
  }
  return text;
})();

/** One answer for each point, with the longest reason. */
export const answersTo = (policy: Policy, role: Role): Pick<Predicate, 'checklist'> => {
  const points = role === 'correctness' || role === 'security' ? policy.review_checklist?.[role] : undefined;
  const note = 'Nothing in this change comes near it. '.repeat(8).slice(0, 299);
  return points ? { checklist: points.map(() => ({ holds: 'not_applicable', note })) } : {};
};
