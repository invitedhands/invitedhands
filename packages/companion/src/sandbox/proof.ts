import { z } from 'zod';

/** What a container has to see, and not see, before it counts as isolated. */

export const ProbeReport = z.object({
  uid: z.int(),
  gid: z.int(),
  interfaces: z.array(z.string()),
  dns_resolved: z.boolean(),
  connected: z.array(z.string()),
  root_write: z.array(z.string()),
  work_write: z.string(),
  tmp_exec: z.string(),
  visible_host_paths: z.array(z.string()),
  mounts: z.array(z.string()),
  environment: z.array(z.string()),
  capabilities: z.array(z.string().optional()),
  no_new_privs: z.string().nullable(),
  seccomp: z.string().nullable(),
  kernel: z.string(),
  pids_max: z.string().nullable(),
  memory_max: z.string().nullable(),
});
export type ProbeReport = z.infer<typeof ProbeReport>;

/** What Docker and the official Node image set by themselves, plus our two. Anything else came from the host. */
const EXPECTED_ENV = new Set([
  'CI',
  'HOME',
  'HOSTNAME',
  'NODE_VERSION',
  'PATH',
  'PWD',
  'SHLVL',
  'YARN_VERSION',
]);

/**
 * Where something may be mounted: the folders of the system, the three files that the engine writes for each container,
 * and our own empty folders. Podman adds an empty `/run` and `/var/tmp`, and a file that says that it is a container.
 * Everything else comes from this computer, whatever its folders are called there.
 */
const EXPECTED_MOUNT =
  /^\/(?:(?:proc|sys|dev)(?:\/.*)?|etc\/(?:resolv\.conf|hostname|hosts)|work|tmp|harness|run|var\/tmp|run\/\.containerenv)?$/;

/** Turns what the container saw into a verdict. Every failed line makes the sandbox unavailable. */
export function judgeProbe(report: ProbeReport): { problems: string[]; notes: string[] } {
  const visible = [
    ...report.visible_host_paths,
    ...report.mounts.filter((place) => !EXPECTED_MOUNT.test(place)),
    // Every container has this one, so without it the list proves nothing.
    ...(report.mounts.includes('/') ? [] : ['an unknown list of folders']),
  ];
  const checks: [boolean, string, string][] = [
    [
      report.interfaces.every((name) => name === 'lo') &&
        report.connected.length === 0 &&
        !report.dns_resolved,
      'No network: only the loopback interface exists, and name lookup and outgoing connections fail.',
      'The container can reach a network.',
    ],
    [
      report.root_write.every((code) => code === 'EROFS'),
      'The root file system is read-only.',
      'The root file system can be written.',
    ],
    [report.uid !== 0 && report.gid !== 0, `Runs as user ${report.uid}, not root.`, 'Runs as root.'],
    [
      report.capabilities.every((value) => value !== undefined && /^0+$/.test(value)),
      'All capabilities are dropped.',
      'Some capabilities are still present.',
    ],
    [report.no_new_privs === '1', 'Gaining new privileges is blocked.', 'New privileges can be gained.'],
    [report.seccomp === '2', 'A system call filter is active.', 'No system call filter is active.'],
    [
      visible.length === 0,
      'No folder of this computer and no engine socket is visible.',
      `Visible from inside: ${visible.join(', ')}`,
    ],
    [
      report.environment.every((name) => EXPECTED_ENV.has(name)),
      'No environment variable from this computer is visible.',
      `Unexpected environment variables: ${report.environment.filter((name) => !EXPECTED_ENV.has(name)).join(', ')}`,
    ],
    [
      /^\d+$/.test(report.pids_max ?? '') && /^\d+$/.test(report.memory_max ?? ''),
      `Limits are enforced: ${report.pids_max} processes, ${report.memory_max} bytes of memory.`,
      'Process and memory limits are not enforced.',
    ],
    [
      report.tmp_exec !== 'ok' && report.work_write === 'ok',
      'Programs cannot be started from the temporary folder.',
      'The temporary folders have the wrong permissions.',
    ],
  ];
  return {
    problems: checks.filter(([ok]) => !ok).map(([, , problem]) => problem),
    notes: checks.filter(([ok]) => ok).map(([, note]) => note),
  };
}

export const NetworkReport = z.object({
  direct: z.array(z.object({ target: z.string(), code: z.string() })),
  through_proxy: z.array(z.object({ target: z.string(), status: z.int() })),
  other_site: z.boolean(),
  registry: z.boolean(),
});
export type NetworkReport = z.infer<typeof NetworkReport>;

/** What a container saw that may reach package registries only. An empty list means that this is all it can reach. */
export function judgeNetwork(report: NetworkReport): string[] {
  // A refusal is an answer: somebody is there.
  const silent = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT']);
  const answered = report.direct.filter(({ code }) => !silent.has(code)).map(({ target }) => target);
  const let_through = report.through_proxy.filter(({ status }) => status !== 403).map(({ target }) => target);
  return [
    ...(answered.length > 0 ? [`A container that fetches packages reaches ${answered.join(', ')}.`] : []),
    ...(let_through.length > 0 ? [`The proxy for packages lets through ${let_through.join(', ')}.`] : []),
    ...(report.other_site ? ['The proxy for packages lets through other sites on the same servers.'] : []),
    ...(report.registry ? [] : ['The public website for packages could not be reached through the proxy.']),
  ];
}

/** Ends with 42 only when the container has the protections that the maintainer's commands need. */
export const COMMAND_PROBE = [
  '[ "$(id -u):$(id -g)" = 65534:65534 ]',
  '[ "$(wc -l </proc/net/route)" -le 1 ]',
  '! touch /probe 2>/dev/null',
  '! touch /usr/probe 2>/dev/null',
  "grep -q '^CapEff:[[:space:]]*0*$' /proc/self/status",
  "grep -q '^CapBnd:[[:space:]]*0*$' /proc/self/status",
  "grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status",
  "grep -q '^Seccomp:[[:space:]]*2$' /proc/self/status",
  'touch "$HOME/probe" /tmp/probe',
  '[ "$(cat probe.txt)" = here ]',
  'exit 42',
].join(' && ');
