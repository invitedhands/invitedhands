import { randomBytes } from 'node:crypto';
import type { SqlDriver } from '../src/driver.ts';
import { DAY, HOUR, MINUTE } from '../src/limits.ts';
import type { TaskRow } from '../src/rows.ts';
import { placeOf, randomPlace } from '../src/sample.ts';

/** Fills a database as if many projects had used it for months. Only what a claim looks at is realistic. */

export interface Size {
  projects: number;
  tasks: number;
  /** The first project has this many changes in progress. */
  busiest: number;
  /** So many finished checks are on the list of the first project. */
  results?: number;
  /** So many pull requests without a label wait in each project, all by authors who had their two checks this week. */
  standing?: number;
}

/** The newest commit of every pull request in `fixtures/worker.ts`. */
const HEAD = 'e'.repeat(40);

const hex = (prefix: string): string => `${prefix}_${randomBytes(16).toString('hex')}`;

export function fill(sql: SqlDriver, now: number, size: Size): void {
  const { projects, tasks, busiest, results = 0, standing = 0 } = size;
  const insert = (table: string, row: Record<string, string | number | null>): void => {
    const names = Object.keys(row);
    sql.exec(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
  };
  const summary = {
    types: ['documentation'],
    test_profile: 'node-test',
    own_commands: false,
    submission_mode: 'verified_only',
    invitation: null,
    suggested_share_percent: null,
    condition: null,
    max_active: 50,
    weekly_cap: 100,
    max_open: 50,
    checks: { max_active: 50, max_per_week: 100 },
  };
  const names = Array.from({ length: projects }, (_, i) => ({ owner: `own${i % 97}`, name: `r${i}` }));
  const keys = names.map(({ owner, name }) => `${owner}/${name}`);
  for (const [i, { owner, name }] of names.entries())
    insert('repositories', {
      key: keys[i]!,
      owner,
      name,
      accepting: 1,
      blocked: 0,
      summary: JSON.stringify(summary),
      issues: JSON.stringify(Array.from({ length: 20 }, (_, n) => 5000 + n)),
      pulls: '[]',
      checked_at: now,
      refresh_at: now + HOUR,
      quiet_until: 0,
      failures: 0,
      offers: standing > 0 ? 3 : 1,
      place: placeOf(owner, 'made up'),
      spot: randomPlace(),
      since: 0,
      standing: JSON.stringify({
        next: null,
        pulls: Array.from({ length: standing }, (_, n) => ({
          number: 200_000 + n,
          created_at: now - 9 * DAY + n,
          head_commit: HEAD,
          author: `github:${4_000_000 + i * standing + n}`,
        })),
      }),
    });
  for (let i = 0; i < projects * standing; i++)
    for (const ago of [DAY, 2 * DAY])
      insert('standing_checks', {
        author: `github:${4_000_000 + i}`,
        started_at: now - ago,
        task_id: hex('task'),
        repo: keys[(i + ago / DAY) % projects]!,
      });
  for (let i = 0; i < results; i++)
    insert('reports', {
      repo: keys[0]!,
      pull: 300_000 + i,
      head_commit: HEAD,
      task_id: hex('task'),
      listed: 1,
      base_branch: 'main',
      candidate_digest: `sha256:${'0'.repeat(64)}`,
      rank: 1 + (i % 2),
      decided_at: now - i * MINUTE,
      title: 'Improve it',
      reason: i % 2 === 0 ? null : 'It breaks the second example.',
    });
  const task = (i: number, repo: string): void => {
    const kind = i % 20;
    const reviewing = kind < 12;
    const state = reviewing
      ? 'independent_review'
      : kind < 15
        ? 'implementing'
        : kind < 16
          ? 'qualified'
          : 'submitted';
    const id = hex('task');
    const author = `github:${1_000_000 + i}`;
    const row: Partial<TaskRow> = {
      id,
      repo,
      issue: i + 1,
      epoch: 1,
      type: 'documentation',
      state,
      open: 1,
      version: 1,
      fence: 1,
      revision: 0,
      implementer_device: hex('dev'),
      implementer_owner: author,
      task_digest: 'sha256:0',
      candidate_digest: 'sha256:0',
      reviews: 2,
      extra_reviews: '[]',
      overlap: 0,
      profile: 'node-test',
      evaluate: 0,
      checked_at: now,
      simulated: 0,
      created_at: now - HOUR,
      stepped_at: now - HOUR,
      seats_since: now - HOUR,
      ...(state === 'submitted' ? { pull_request: 10_000 + i, submitted_at: now - HOUR } : {}),
    };
    insert('tasks', row as Record<string, string | number | null>);
    insert('documents', {
      task_id: id,
      checks: '[]',
      feedback: '[]',
      envelope: `{"n":"${'x'.repeat(3000)}"}`,
    });
    insert('candidates', {
      task_id: id,
      revision: 0,
      digest: 'sha256:0',
      registered_at: now,
      changeset: '{}',
      outline: '{}',
      static_checks: '[]',
    });
    const seat = (n: number, role: string) => ({ task_id: id, seat: n, role, device_id: hex('dev') });
    const statement = {
      lease_id: '',
      revision: 0,
      objects: 0,
      assigned: 'chance',
      received_at: now,
      envelope: '{}',
      familiar: 'known',
    };
    for (const [n, role] of [
      [0, 'implementer'],
      [1, 'correctness'],
      [2, 'security'],
    ] as const)
      if (state !== 'implementing' && (!reviewing || n <= kind % 3))
        insert('attestations', {
          ...seat(n, role),
          ...statement,
          lease_id: hex('lease'),
          fills: 1,
          withheld: 0,
          owner: n === 0 ? author : `github:${2_000_000 + i * 3 + n}`,
        });
    if (state === 'implementing' || (reviewing && i % 4 === 0))
      insert('leases', {
        ...(reviewing ? seat(3, 'test_run') : seat(0, 'implementer')),
        id: hex('lease'),
        owner: `github:${3_000_000 + i}`,
        fence: 1,
        granted_at: now - MINUTE,
        expires_at: now + HOUR,
        assigned: reviewing ? 'chance' : null,
        familiar: 'known',
      });
    if (state === 'submitted')
      insert('releases', {
        repo,
        task_id: id,
        owner: author,
        device_id: hex('dev'),
        branch: '',
        base_branch: 'main',
        issued_at: now - HOUR,
        expires_at: now - HOUR,
        submitted_at: now - HOUR,
        envelope: '{}',
      });
  };
  for (let i = 0; i < tasks; i++) task(i, keys[i < busiest ? 0 : i % projects]!);
  // Finished work that is kept for a while.
  for (let i = 0; i < tasks; i++)
    insert('issues', {
      repo: keys[i % projects]!,
      number: 100_000 + i,
      epoch: 1,
      approval: 'x',
      abandoned: 0,
      spent: 1,
      look_at: 0,
    });
  sql.exec('UPDATE repositories SET checked_at = ? WHERE key = ?', now - DAY + HOUR, keys[0]!);
}
