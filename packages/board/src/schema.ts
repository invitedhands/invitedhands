import type { SqlDriver } from './driver.ts';

/**
 * Written rows are the scarcest quota on the free plan and every index entry counts as one, so tables are clustered
 * on the key they are read by. An index exists only where a request would otherwise read more rows the more projects
 * take part.
 */

const V1 = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
  // `owner` is a person, `login` only their present name. See personKey. `seen`: the day on which it asked something, noted
  // again after a month at the earliest. A computer that is gone for a year is forgotten.
  `CREATE TABLE devices (
    device_id TEXT PRIMARY KEY, public_key TEXT NOT NULL, owner TEXT NOT NULL, login TEXT NOT NULL,
    standing TEXT NOT NULL, enrolled_at INTEGER NOT NULL, revoked_at INTEGER, gist TEXT, gist_version TEXT,
    seen INTEGER NOT NULL
  ) WITHOUT ROWID`,
  // The login is the one the operator named. An account that deleted its data can be unblocked only by that.
  `CREATE TABLE blocked_owners (
    owner TEXT PRIMARY KEY, login TEXT NOT NULL, blocked_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
  // Versions in which two people found something dangerous, and whoever gets no work for a while because of that. See
  // `kept-out.ts`. Both stay when somebody deletes their data, or they could go on at once.
  `CREATE TABLE caught (
    owner TEXT NOT NULL, task_id TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (owner, task_id, revision)
  ) WITHOUT ROWID`,
  `CREATE TABLE kept_out (
    owner TEXT PRIMARY KEY, login TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER NOT NULL, times INTEGER NOT NULL
  ) WITHOUT ROWID`,
  // Whoever left while others looked at a change of theirs, and until when they write nothing. It stays when they go.
  'CREATE TABLE left_in_review (owner TEXT PRIMARY KEY, until INTEGER NOT NULL) WITHOUT ROWID',
  // Everybody who is not new here, and since when. Never why.
  `CREATE TABLE known (owner TEXT PRIMARY KEY, since INTEGER NOT NULL) WITHOUT ROWID`,
  // For whose projects somebody new worked on a change that was merged. `place`: a number for the owner of the project,
  // see `personPlace`. `at`: when the first of these jobs began. `repo`: only until the project was looked at.
  `CREATE TABLE helped (
    owner TEXT NOT NULL, place INTEGER NOT NULL, at INTEGER NOT NULL, repo TEXT, PRIMARY KEY (owner, place)
  ) WITHOUT ROWID`,
  // The signed creation time leads the key, so pruning is a range delete.
  `CREATE TABLE nonces (
    created INTEGER NOT NULL, nonce TEXT NOT NULL, PRIMARY KEY (created, nonce)
  ) WITHOUT ROWID`,
  // `offers`: whether somebody could start something there, see `OFFERS`. `asked_by`: who put the label on
  // the first issue that we read there. `place`: the same number for all projects of one person, see `placeOf`, so that
  // a claim can look at a few people from anywhere in the list. `spot`: a random number, for one of their projects.
  // `since` and `helpers`: until when a project counts as new, see `isStillNew`. `states_at`: when GitHub was last asked what
  // became of our pull requests. `standing`: pull requests that the policy asks to check without a label, see
  // `StandingList`. `plans`: issues that wait for a suggestion how to split them. They are not in `issues`.
  // `stopped_at`: blocked by itself, because of what is in `given_back`.
  `CREATE TABLE repositories (
    key TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, accepting INTEGER NOT NULL,
    blocked INTEGER NOT NULL, summary TEXT, issues TEXT NOT NULL, pulls TEXT NOT NULL, checked_at INTEGER NOT NULL,
    refresh_at INTEGER NOT NULL, quiet_until INTEGER NOT NULL, failures INTEGER NOT NULL,
    offers INTEGER NOT NULL DEFAULT 0, place INTEGER NOT NULL, states_at INTEGER NOT NULL DEFAULT 0,
    standing TEXT NOT NULL DEFAULT '{"next":null,"pulls":[]}', plans TEXT NOT NULL DEFAULT '[]', stopped_at INTEGER,
    asked_by TEXT, spot INTEGER NOT NULL, since INTEGER NOT NULL, helpers TEXT NOT NULL DEFAULT '[]',
    project_id INTEGER
  ) WITHOUT ROWID`,
  `CREATE INDEX repositories_offers ON repositories (offers, place, spot)`,
  // Issues and pull requests, because GitHub numbers both in one series. Only pull requests use `head_commit`:
  // the commit that this label stands for. `look_at`: when reading it again may be worth it. `refusal`: why nobody can
  // take it, noted before it is read, see `IssueRow`. `approval` is the time of the label, or 'policy' for a check that
  // started without one, or '' as long as nothing started. `plan_task` leads to the newest plan for this issue. `plan_since` and
  // `plan_digest`: the commit and the text it was written for. They stay when the plan is deleted, because its parts
  // take longer.
  // `plan_outdated`: the text was another one when we last looked, at `plan_checked_at`. `dropped_at`: when somebody new
  // gave it up. `put_aside`: what went wrong with the change, when the project was asked and nobody answered.
  `CREATE TABLE issues (
    repo TEXT NOT NULL, number INTEGER NOT NULL, epoch INTEGER NOT NULL, approval TEXT NOT NULL,
    abandoned INTEGER NOT NULL, spent INTEGER NOT NULL,
    head_commit TEXT, look_at INTEGER NOT NULL DEFAULT 0, title TEXT, refusal TEXT, plan_task TEXT,
    plan_since TEXT, plan_digest TEXT, plan_outdated INTEGER NOT NULL DEFAULT 0,
    plan_checked_at INTEGER NOT NULL DEFAULT 0, dropped_at INTEGER NOT NULL DEFAULT 0, put_aside TEXT,
    PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`,
  // Drafts that ended because a person wants the issue, and who that was, so that nobody ends one after the other.
  `CREATE TABLE gave_way (
    repo TEXT NOT NULL, number INTEGER NOT NULL, person TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`,
  `CREATE INDEX gave_way_to ON gave_way (person)`,
  // The accounts behind the names in a policy. `account`: the number on the day when we first read the name there, null
  // when nobody had it. `present`: the same at the last look. Whoever takes over a name later is somebody else.
  `CREATE TABLE named (
    repo TEXT NOT NULL, login TEXT NOT NULL, account INTEGER, present INTEGER, looked_at INTEGER NOT NULL,
    PRIMARY KEY (repo, login)
  ) WITHOUT ROWID`,
  // Projects that a search at GitHub has found and that were looked at, also those that do not take part. `policy`: which
  // text of the policy file was read. `looks`: how often until now.
  `CREATE TABLE looked_for (
    key TEXT PRIMARY KEY, owner TEXT NOT NULL, policy TEXT NOT NULL, looks INTEGER NOT NULL, until INTEGER NOT NULL
  ) WITHOUT ROWID`,
  // Who on the list of a project has added it: they ask for work there by its name. `at`: about when they last did.
  `CREATE TABLE joined (
    repo TEXT NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (repo, owner)
  ) WITHOUT ROWID`,
  // People who wrote under an issue that they want to do it themselves. Read again with the issue, see `noteSpokenFor`.
  `CREATE TABLE spoken_for (
    repo TEXT NOT NULL, number INTEGER NOT NULL, login TEXT NOT NULL, since INTEGER NOT NULL,
    PRIMARY KEY (repo, number, login)
  ) WITHOUT ROWID`,
  // The last lines: `author` (present login) and `author_owner` (see personKey) belong to a pull request that somebody
  // else made. It has no implementer here. `head_commit` and `title` are those of the pull request, also of our own.
  // `pushed`: our own got other commits after it was checked.
  // `seats_since`: when the newest of the open review seats was added. `open_since`: since when volunteers could take a
  // pull request that was there already. `part_of`: the issue that this one is a part of.
  // `built_by`: only for the last part of a goal. `profile` and `tests_first`: about the test run. `trusted`,
  // `security_by` and `invited`: people whom the maintainer named. `by_licence`: not for people who named no project. `author_is` and
  // `newcomer_left`: whether somebody new can still take part. `own_from`: from when on people of the project may finish
  // the checks themselves. `stepped_at`, `decide_at`, `asked_at`, `writers` and `left_out`: about a change that goes back
  // and forth. See `TaskRow`.
  `CREATE TABLE tasks (
    id TEXT PRIMARY KEY, repo TEXT NOT NULL, issue INTEGER NOT NULL, epoch INTEGER NOT NULL,
    type TEXT NOT NULL, state TEXT NOT NULL, open INTEGER NOT NULL, version INTEGER NOT NULL,
    fence INTEGER NOT NULL, revision INTEGER NOT NULL, implementer_device TEXT, implementer_owner TEXT,
    task_digest TEXT NOT NULL, candidate_digest TEXT, reviews INTEGER NOT NULL, extra_reviews TEXT NOT NULL,
    set_aside INTEGER NOT NULL DEFAULT 0, left_objections TEXT NOT NULL DEFAULT '[]',
    unanswered INTEGER NOT NULL DEFAULT 0,
    overlap INTEGER NOT NULL, profile TEXT, tests_first INTEGER NOT NULL DEFAULT 0, evaluate INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    simulated INTEGER NOT NULL, evidence_digest TEXT, pull_request INTEGER, created_at INTEGER NOT NULL,
    submitted_at INTEGER, closed_at INTEGER, author TEXT, author_owner TEXT,
    head_commit TEXT, seats_since INTEGER NOT NULL, open_since INTEGER, draw_at INTEGER NOT NULL DEFAULT 0, title TEXT,
    pushed INTEGER NOT NULL DEFAULT 0,
    trusted TEXT, security_by TEXT, invited TEXT, by_licence INTEGER NOT NULL DEFAULT 0, part_of INTEGER, built_by TEXT, asked_by TEXT,
    author_is TEXT NOT NULL DEFAULT 'known', newcomer_left INTEGER NOT NULL DEFAULT 0, own_from INTEGER,
    stepped_at INTEGER NOT NULL, decide_at INTEGER, asked_at INTEGER, writers TEXT NOT NULL DEFAULT '[]',
    left_out TEXT NOT NULL DEFAULT '[]', only_writer INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID`,
  // The database itself refuses a second open task for one issue.
  `CREATE UNIQUE INDEX tasks_open ON tasks (repo, issue) WHERE open = 1`,
  `CREATE INDEX tasks_parts ON tasks (repo, part_of) WHERE part_of IS NOT NULL`,
  // Task ids are random, so the tasks that follow a random id are a fair sample of those that wait for a review.
  `CREATE INDEX tasks_review ON tasks (evaluate, id) WHERE open = 1 AND state = 'independent_review'`,
  // Changes for which it is time to draw a reviewer.
  `CREATE INDEX tasks_draw ON tasks (evaluate, draw_at) WHERE open = 1 AND state = 'independent_review'`,
  // The same for changes that wait for their next version.
  `CREATE INDEX tasks_versions ON tasks (id)
    WHERE open = 1 AND state = 'changes_requested' AND asked_at IS NULL`,
  // The same for finished changes, whose pull request somebody can open.
  `CREATE INDEX tasks_finished ON tasks (id) WHERE open = 1 AND state = 'qualified'`,
  // Only for a change that went back at least once: what reviewers found and proposed, as JSON. See `rounds.ts`.
  `CREATE TABLE rounds (task_id TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID`,
  // `confirmations`: sentences of the project that the person who submits has to confirm. `to_check`: only while a
  // change waits for the final check, what whoever has it gets to read. See `Decision`.
  `CREATE TABLE documents (
    task_id TEXT PRIMARY KEY, checks TEXT NOT NULL, feedback TEXT NOT NULL,
    confirmations TEXT NOT NULL DEFAULT '[]', envelope TEXT NOT NULL, to_check TEXT
  ) WITHOUT ROWID`,
  // Only live leases have a row, so this table stays small enough to scan. One lease per seat, by key.
  `CREATE TABLE leases (
    task_id TEXT NOT NULL, seat INTEGER NOT NULL, id TEXT NOT NULL, role TEXT NOT NULL,
    device_id TEXT NOT NULL, owner TEXT NOT NULL, fence INTEGER NOT NULL, granted_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, assigned TEXT, provider TEXT, familiar TEXT NOT NULL, PRIMARY KEY (task_id, seat)
  ) WITHOUT ROWID`,
  // Who was offered what. This is what keeps reviews independent after a lease is gone. `author`: whose work was
  // reviewed. It is never shown to the reviewer. `type`: that of the task. `apart`: 1 in the person's own project and in
  // one that only takes people from a list. What they do there says nothing about them elsewhere. Rows about a plan stay longer than its task,
  // because whoever wrote or read it reviews none of its parts.
  `CREATE TABLE participation (
    owner TEXT NOT NULL, task_id TEXT NOT NULL, revision INTEGER NOT NULL, role TEXT NOT NULL,
    repo TEXT NOT NULL, issue INTEGER NOT NULL, epoch INTEGER NOT NULL, granted_at INTEGER NOT NULL,
    outcome TEXT, ended_at INTEGER, author TEXT, type TEXT NOT NULL, apart INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner, task_id, revision, role)
  ) WITHOUT ROWID`,
  // Who asked for reviews in the last day, and for which, see `draw.ts`. `at`: the hour in which they last did. `known`: 1
  // for people we know. `spot`: a random number.
  `CREATE TABLE asked (
    owner TEXT PRIMARY KEY, at INTEGER NOT NULL, known INTEGER NOT NULL, spot INTEGER NOT NULL, request TEXT NOT NULL
  ) WITHOUT ROWID`,
  `CREATE INDEX asked_spot ON asked (known, spot)`,
  // Reviews that wait for the person who was drawn. `how`: what the evidence says about it, see `Assigned`.
  `CREATE TABLE drawn (
    task_id TEXT NOT NULL, seat INTEGER NOT NULL, owner TEXT NOT NULL, at INTEGER NOT NULL, how TEXT NOT NULL,
    PRIMARY KEY (task_id, owner)
  ) WITHOUT ROWID`,
  `CREATE INDEX drawn_for ON drawn (owner, at)`,
  // Jobs that came back for a reason that the maintainer has to know, see `given-back.ts`. `author`: who wrote the
  // change, also when they give it back themselves. `about_project`: 1 when the cause can only be the project or
  // `author`, and not somebody else's review or pull request. `settled`: the project was started again after it, so its
  // owner cannot stop that project any more. `seen`: the operator did that. The rows stay when their owner leaves, or an
  // account that comes back could report the same project once more.
  `CREATE TABLE given_back (
    repo TEXT NOT NULL, number INTEGER NOT NULL, owner TEXT NOT NULL, epoch INTEGER NOT NULL, at INTEGER NOT NULL,
    reason TEXT NOT NULL, author TEXT, about_project INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (repo, number, owner)
  ) WITHOUT ROWID`,
  `CREATE INDEX given_back_owner ON given_back (owner, at)`,
  // The outline is the change without its lines. Most checks need no more, and reading less keeps them cheap. The
  // static checks are kept because working them out again for every decision takes too long. `moved`: 1 when we put this
  // version onto newer code of the project, so that the next writer can go on from there. Nobody handed it in like this.
  `CREATE TABLE candidates (
    task_id TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL, registered_at INTEGER NOT NULL,
    changeset TEXT, outline TEXT, static_checks TEXT NOT NULL, moved INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (task_id, revision)
  ) WITHOUT ROWID`,
  `CREATE TABLE attestations (
    task_id TEXT NOT NULL, lease_id TEXT NOT NULL, revision INTEGER NOT NULL, seat INTEGER NOT NULL,
    role TEXT NOT NULL, device_id TEXT NOT NULL, owner TEXT NOT NULL, fills INTEGER NOT NULL,
    objects INTEGER NOT NULL, withheld INTEGER NOT NULL, assigned TEXT, provider TEXT,
    received_at INTEGER NOT NULL, envelope TEXT NOT NULL, nonce TEXT, familiar TEXT NOT NULL,
    PRIMARY KEY (task_id, lease_id)
  ) WITHOUT ROWID`,
  // The public record, see `record.ts`. An entry is a fingerprint made with the `nonce` of a statement. When the
  // statement is deleted the number is gone as well, and nobody can tell whose entry it was.
  `CREATE TABLE record_entries (day TEXT NOT NULL, leaf TEXT NOT NULL, PRIMARY KEY (day, leaf)) WITHOUT ROWID`,
  // Entries that were not there in time, because a backup was played back. `at`: when they came after all.
  `CREATE TABLE record_late (leaf TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE record_lines (
    number INTEGER PRIMARY KEY, day TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, envelope TEXT NOT NULL,
    groups TEXT, secret TEXT
  )`,
  // What a reviewer has against code that is, or may be, merged already. The maintainer has to learn it whatever becomes
  // of the work, and nobody else may read it. `goal`: the large issue when it is about all of its parts together, and
  // otherwise the same number as `part`. `objects`: 1 when it is why the reviewer objected. Otherwise nobody but the
  // maintainer learns that it exists.
  `CREATE TABLE private_notes (
    repo TEXT NOT NULL, goal INTEGER NOT NULL, at INTEGER NOT NULL, device_id TEXT NOT NULL, part INTEGER NOT NULL,
    objects INTEGER NOT NULL, said TEXT NOT NULL, read_at INTEGER, PRIMARY KEY (repo, goal, at, device_id)
  ) WITHOUT ROWID`,
  // Found by the verification code people see in a pull request. The same change in a copy of a repository has the
  // same code, so the task belongs to the key. A withdrawn row answers why it no longer counts. `whole` is 0 once
  // the details are deleted and only the certificate is left. From then on `writer` and `opener` are the two people whose
  // names are in it, because it goes when one of them deletes their data. `opener`: only when somebody else opened it.
  `CREATE TABLE evidence (
    candidate_digest TEXT NOT NULL, task_id TEXT NOT NULL, repo TEXT NOT NULL, decided_at INTEGER NOT NULL, open INTEGER NOT NULL,
    whole INTEGER NOT NULL, withdrawn TEXT, body TEXT NOT NULL, writer TEXT, opener TEXT,
    PRIMARY KEY (candidate_digest, task_id)
  ) WITHOUT ROWID`,
  `CREATE INDEX evidence_writer ON evidence (writer) WHERE writer IS NOT NULL`,
  `CREATE INDEX evidence_opener ON evidence (opener) WHERE opener IS NOT NULL`,
  // Leads from a commit of a pull request to the evidence of its newest check. `listed`: it is the newest check of a
  // pull request that is open as far as we know. For `rank` see `RANKS`. `notes`: what the automatic checks suspect.
  `CREATE TABLE reports (
    repo TEXT NOT NULL, pull INTEGER NOT NULL, head_commit TEXT NOT NULL, task_id TEXT NOT NULL,
    candidate_digest TEXT NOT NULL, listed INTEGER NOT NULL, rank INTEGER NOT NULL, decided_at INTEGER NOT NULL,
    base_branch TEXT NOT NULL, title TEXT, reason TEXT, notes TEXT NOT NULL DEFAULT '[]',
    tests_run INTEGER, PRIMARY KEY (repo, pull, head_commit)
  ) WITHOUT ROWID`,
  `CREATE INDEX reports_list ON reports (repo, rank, decided_at, pull) WHERE listed = 1`,
  // `envelope` is the signed permission. It names everybody who took part, so it goes as soon as nobody can use it.
  `CREATE TABLE releases (
    repo TEXT NOT NULL, task_id TEXT NOT NULL, branch TEXT NOT NULL, base_branch TEXT NOT NULL,
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, submitted_at INTEGER, envelope TEXT NOT NULL,
    owner TEXT NOT NULL, device_id TEXT NOT NULL,
    PRIMARY KEY (repo, task_id)
  ) WITHOUT ROWID`,
  `CREATE INDEX releases_owner ON releases (owner, repo)`,
  `CREATE INDEX releases_device ON releases (device_id)`,
  // Who got the change of somebody else to open its pull request, until its work ends. `until`: nobody else gets it
  // before that. `closed_at`: when we saw that they closed it again. `passed_on`: 1 when they gave
  // their turn back before they had a permission. See `store/openings.ts`.
  `CREATE TABLE openings (
    task_id TEXT NOT NULL, owner TEXT NOT NULL, device_id TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL,
    closed_at INTEGER, passed_on INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (task_id, owner)
  ) WITHOUT ROWID`,
  `CREATE INDEX openings_owner ON openings (owner)`,
  // Checks that started because of the policy and not because of a label: how many a project and an author had lately.
  `CREATE TABLE standing_checks (
    author TEXT NOT NULL, started_at INTEGER NOT NULL, repo TEXT NOT NULL, task_id TEXT NOT NULL,
    PRIMARY KEY (author, started_at, task_id)
  ) WITHOUT ROWID`,
  `CREATE INDEX standing_checks_repo ON standing_checks (repo, started_at)`,
  // Policy files that somebody is reading or that nobody could finish reading, see `SlowPolicies`.
  `CREATE TABLE unread_policies (digest TEXT PRIMARY KEY, started_at INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE webhook_deliveries (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL) WITHOUT ROWID`,
  // Clustered by device so that one person's rows can be exported without reading everybody's.
  `CREATE TABLE audit (
    device_id TEXT NOT NULL, at INTEGER NOT NULL, n INTEGER NOT NULL, event TEXT NOT NULL, task_id TEXT,
    PRIMARY KEY (device_id, at, n)
  ) WITHOUT ROWID`,
  `CREATE TRIGGER audit_append_only BEFORE UPDATE ON audit
    BEGIN SELECT RAISE(ABORT, 'audit rows are never changed'); END`,
];

/** Columns and tables added later, so that a database which exists already gets them without being rewritten. */
const V2 = [
  // 1 when they said that they do not send it, or were blocked or left. See `store/openings.ts`.
  'ALTER TABLE openings ADD COLUMN returned INTEGER NOT NULL DEFAULT 0',
  // GitHub's number for the account that owns the project. A login can be given up and registered by somebody else.
  'ALTER TABLE repositories ADD COLUMN owner_account INTEGER',
  // The HTTP request that used the nonce, when it may go on with further steps. See `spendForClaim`.
  'ALTER TABLE nonces ADD COLUMN request TEXT',
  // Earlier rows of `participation` for a seat that the same person took again, so that every time still counts.
  `CREATE TABLE participation_before (
    owner TEXT NOT NULL, task_id TEXT NOT NULL, revision INTEGER NOT NULL, role TEXT NOT NULL,
    repo TEXT NOT NULL, issue INTEGER NOT NULL, epoch INTEGER NOT NULL, granted_at INTEGER NOT NULL,
    outcome TEXT, ended_at INTEGER, author TEXT, type TEXT NOT NULL, apart INTEGER NOT NULL DEFAULT 0,
    n INTEGER NOT NULL, PRIMARY KEY (owner, task_id, revision, role, n)
  ) WITHOUT ROWID`,
];

/** The accounts behind the names of a policy, one row for each project. `named` stays empty from here on. */
const V3 = [
  // `people`: JSON object from login to `[account, present, looked_at]`, see `store/named.ts`.
  'CREATE TABLE named_lists (repo TEXT PRIMARY KEY, people TEXT NOT NULL) WITHOUT ROWID',
  `INSERT INTO named_lists (repo, people)
    SELECT repo, json_group_object(login, json_array(account, present, looked_at)) FROM named GROUP BY repo`,
  'DELETE FROM named',
];

/** The account behind `asked_by`. Null for rows that were written before it was read. */
const V4 = [
  'ALTER TABLE repositories ADD COLUMN asked_by_account INTEGER',
  'ALTER TABLE tasks ADD COLUMN asked_by_account INTEGER',
];

/** Each entry moves the schema one version forward. Never edit an entry that has been deployed; add another. */
const MIGRATIONS: readonly (readonly string[])[] = [V1, V2, V3, V4];

export function migrate(sql: SqlDriver, migrations = MIGRATIONS): void {
  sql.transaction(() => {
    sql.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
    const row = sql.exec('SELECT version FROM schema_version')[0];
    const current = row ? Number(row.version) : 0;
    if (current > migrations.length)
      throw new Error(`database schema ${current} is newer than this program (${migrations.length})`);
    if (current === migrations.length) return;
    for (const statements of migrations.slice(current)) for (const text of statements) sql.exec(text);
    if (row) sql.exec('UPDATE schema_version SET version = ?', migrations.length);
    else sql.exec('INSERT INTO schema_version (version) VALUES (?)', migrations.length);
  });
}
