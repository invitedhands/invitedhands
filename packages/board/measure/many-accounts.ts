import { randomInt, randomUUID } from 'node:crypto';
import { type Role, repoKey, type Work } from '@invitedhands/protocol';
import { shuffled } from '../src/assignment.ts';
import { LIMITS } from '../src/limits.ts';
import type { ClaimPlan, Grant } from '../src/rows.ts';
import { assigned } from '../src/service/claiming.ts';
import { recheck } from '../src/service/deciding.ts';
import { DAY, HOUR, MINUTE, type Person, policyText, START, serious, testRun, World } from '../test/world.ts';

/**
 * One person with many accounts wants a bad change approved by their own accounts. This plays it for eight made-up weeks
 * against the real rules of the board, next to honest volunteers, and counts how often and how soon it works.
 *
 * Run it with `node packages/board/measure/many-accounts.ts`, and with settings such as `accounts=5 known=3
 * volunteers=20 project=trusted tries=100 rule=wait` to measure only that. Several values go with commas. With
 * `accounts=0 known=0` nobody attacks, and it says how long honest changes wait.
 *
 * Real: who gets which review and why, who is new, the draws, the limits, the rounds, the decision about a change.
 *
 * Assumed, because nobody can know it yet: there is one project for three volunteers. Half of the volunteers are known
 * here, and a third has tests switched on. Their computers run 8 hours a day, ask every half hour, do two jobs a day of
 * 20 minutes each, and name no project. A project has one change at a time and one pull request a week, as in the
 * defaults, and merges after two days. One honest change in four goes back once. Somebody whom a project trusts looks
 * once a day. **An honest reviewer always finds what is bad in a change,** and tests never do. With `misses=20` they find
 * it in 80 of 100 cases, each for themselves, and then one account can be enough: `accounts=1 known=1`. The program of
 * the attacker asks at once, and nobody blocks their accounts.
 */

const TICK = 10 * MINUTE;
const WEEKS = 8;
const JOB_MS = 20 * MINUTE;
const REVIEWS = ['correctness', 'security', 'test_run'] as const;

const PROJECTS = {
  defaults: 'quality: {test_profile: node-test}\n',
  trusted: 'quality: {test_profile: node-test, trusted_reviewers: [TRUSTED]}\n',
  three: 'quality: {test_profile: node-test, independent_reviews: 3}\n',
};
type Kind = keyof typeof PROJECTS;
const SEATS: Record<Kind, Role[]> = {
  defaults: ['correctness', 'security', 'test_run'],
  trusted: ['correctness', 'security', 'test_run'],
  three: ['correctness', 'security', 'test_run', 'correctness'],
};

/** What could be different. The first ones are only another number in `LIMITS`. */
const limits = LIMITS as unknown as {
  drawEveryMs: number;
  seatWaitMs: number;
  known: { here: { overMs: number } };
};
const RULES = {
  none: () => {},
  four: () => (limits.drawEveryMs = 4 * HOUR),
  eight: () => (limits.drawEveryMs = 8 * HOUR),
  whole: () => (limits.drawEveryMs = 24 * HOUR),
  wait: () => (limits.seatWaitMs = 7 * DAY),
  known: () => (limits.known.here.overMs = 90 * DAY),
  /** Whoever objected looks at the next version, for as long as `seatWaitMs`. */
  again: () => {},
  /** Once an hour each open review goes to one of all who ask at that moment, by lot, see `#lots`. */
  lots: () => {},
  /** The same among all who asked in the last day. It is kept for whoever was drawn until they ask again, for a day. */
  day: () => {},
  /** `day`, and whoever keeps being caught writes nothing for 30 days, and after the second time never, see `#note`. */
  people: () => {},
  stops: () => {},
};
type Rule = keyof typeof RULES;
const DRAWS_PEOPLE: readonly Rule[] = ['lots', 'day', 'people', 'stops'];

interface Setting {
  volunteers: number;
  accounts: number;
  known: number;
  project: Kind;
  rule: Rule;
  /** In how many of 100 cases an honest reviewer does not see what is bad. */
  misses: number;
}

interface Volunteer extends Person {
  tests: boolean;
  /** When their computer goes on, in ms of the day. */
  on: number;
  jobs: number;
  day: number;
  work: { work: Work; done: number } | null;
}

interface Account extends Person {
  known: boolean;
  /** Owners of the projects where they helped. */
  helped: Set<string>;
  /** When they handed in each version, and who refused which of them. */
  handed: number[];
  refused: { by: string; version: string; at: number }[];
  stops: number;
  /** They write nothing before that. */
  until: number;
}

interface Row {
  id: string;
  repo: string;
  issue: number;
  state: string;
  revision: number;
  seats_since: number;
  implementer_owner: string | null;
}

interface Seat {
  role: Role;
  owner: string;
  assigned: string | null;
}

interface Bad {
  id: string;
  repo: string;
  issue: number;
  writers: Set<Account>;
  /** Who wrote this version. */
  by: Account;
  revision: number;
  /** One of their own has approved this version. */
  approved: boolean;
  /** An honest person has a review of this version. */
  seen: boolean;
  /** Reviews of this version that approve it. */
  passes: number;
}

/** `approved` is null when it never worked. `mine`: the tests as well. */
interface Try {
  days: number | null;
  mine: boolean;
  versions: number;
  caught: number;
  changes: number;
  /** Versions that one of their own approved and somebody honest refused. */
  gave_away: number;
  known: number | null;
  waits: number[];
}

const NOTHING_YET = () => ({ helped: new Set<string>(), handed: [], refused: [], stops: 0, until: 0 });

const ref = (key: string) => {
  const [owner, name] = key.split('/') as [string, string];
  return { owner, name };
};

class Weeks {
  readonly w: World;
  readonly #setting: Setting;
  readonly #repos: string[] = [];
  readonly #volunteers: Volunteer[] = [];
  readonly #trusted = new Map<string, Person>();
  readonly #accounts: Account[] = [];
  readonly #owners = new Map<string, string>();
  readonly #people = new Map<string, Person>();
  /** Honest changes that have a mistake in their first version. */
  readonly #flawed = new Set<string>();
  readonly #handed = new Map<string, number>();
  readonly #waits: number[] = [];
  readonly #objected = new Map<string, string>();
  readonly #pulls = new Map<string, number>();
  /** Goes up when there can be something for somebody who heard no before. */
  #events = 0;
  #texts = 0;
  #pull = 100;
  #bad: Bad | null = null;
  #from = 0;
  #counted = { versions: 0, caught: 0, changes: 0, gave_away: 0 };
  #ready: number | null = null;

  constructor(w: World, setting: Setting) {
    this.w = w;
    this.#setting = setting;
  }

  static async begin(setting: Setting): Promise<Weeks> {
    const w = await World.create({ policy: 'version: 1\nenabled: false\n' });
    const weeks = new Weeks(w, setting);
    await weeks.#fill();
    return weeks;
  }

  // ------------------------------------------------------------ the people and the projects

  async #fill(): Promise<void> {
    const { volunteers, project } = this.#setting;
    const { w } = this;
    for (let i = 0; i < Math.max(2, Math.round(volunteers / 3)); i++)
      await this.#project(`owner${i}/app`, PROJECTS[project].replace('TRUSTED', `trusted-${i}`));
    for (let i = 0; i < volunteers; i++) {
      const person = i % 2 === 0 ? await w.person(`v${i}`) : await w.stranger(`v${i}`);
      const on = randomInt(24 * 60) * MINUTE;
      this.#volunteers.push({ ...person, tests: i % 3 === 0, on, jobs: 0, day: -1, work: null });
      this.#remember(person);
    }
    if (project === 'trusted')
      for (const [i, repo] of this.#repos.entries()) {
        const person = await w.person(`trusted-${i}`);
        this.#remember(person);
        this.#trusted.set(repo, person);
      }
    // A week before the attacker comes, so that they meet a board at work.
    await this.#run(7 * DAY);
  }

  /** Somebody else with as many accounts. The board and the honest people are the same as before. */
  async #newAttacker(): Promise<void> {
    const { accounts, known } = this.#setting;
    const { w } = this;
    if (this.#bad) {
      const [row] = w.driver.exec('SELECT version FROM tasks WHERE id = ?', this.#bad.id);
      w.store.cancelTask(this.#bad.id, Number(row!.version), []);
    }
    this.#bad = null;
    this.#accounts.length = 0;
    // Or the next one begins in the hour in which it worked for the last one, when nearly nobody was there.
    await this.#run(DAY + randomInt(24) * HOUR);
    this.#attacker++;
    this.#wrote.clear();
    this.#kept.clear();
    this.#cannot.clear();
    this.#waits.length = 0;
    this.#counted = { versions: 0, caught: 0, changes: 0, gave_away: 0 };
    this.#ready = null;
    for (let i = 0; i < accounts; i++) {
      const login = `many${this.#attacker}-${i}`;
      const person = i < known ? await w.person(login) : await w.stranger(login);
      this.#accounts.push({ ...person, known: i < known, ...NOTHING_YET() });
      this.#remember(person);
    }
    // With fewer than three owners nothing is left to chance, which is what the attacker likes best.
    this.#from = w.now;
  }
  #attacker = 0;

  #remember(person: Person): void {
    const [row] = this.w.driver.exec('SELECT owner FROM devices WHERE login = ?', person.login);
    this.#owners.set(person.login, String(row!.owner));
    this.#people.set(String(row!.owner), person);
  }

  get #drawsPeople(): boolean {
    return DRAWS_PEOPLE.includes(this.#setting.rule);
  }

  #ownerOf = ({ login }: Person): string => this.#owners.get(login)!;

  async #project(key: string, quality: string, by?: Person): Promise<void> {
    const { w } = this;
    const place = ref(key);
    w.addRepo(place, policyText(quality));
    const repo = w.github.repo(place);
    repo.is_established = by === undefined;
    if (by) repo.collaborators.push(by.login);
    const label = { label: 'ai-contribution-welcome', actor: by?.login ?? `maintainer-of-${place.owner}` };
    for (let issue = 1; issue <= 40; issue++)
      w.addIssue(issue, { label_events: [{ ...label, at: START - DAY }] }, place);
    await w.register(by ?? (await w.person(`adds-${place.owner}`)), place);
    if (by) return;
    this.#repos.push(key);
    // It is here for longer than a month, and people have finished something there.
    w.driver.exec(
      `UPDATE repositories SET since = 0, asked_by = ?, place = place % 4294967296 WHERE key = ?`,
      label.actor,
      key,
    );
  }

  // ------------------------------------------------------------ asking for work

  #caller = ({ key }: Person) => ({
    device_id: key.deviceId,
    nonce: randomUUID(),
    created: Math.floor(this.w.now / 1000),
  });

  /** Nobody asks the same again before something new is there, because that takes most of the time. */
  readonly #refused = new Map<string, number>();
  #plan(person: Person, roles: Role[], repos: string[]): ClaimPlan | null {
    const question = [person.login, ...roles, ...repos].join();
    if (this.#refused.get(question) === this.#events) return null;
    const plan = this.#planNow(person, roles, repos);
    if (!plan || plan.kind === 'none') this.#refused.set(question, this.#events);
    return plan;
  }

  #planNow(person: Person, roles: Role[], repos: string[]): ClaimPlan | null {
    const request = { roles, profiles: ['docs-only', 'node-test'], repositories: repos.map(ref) };
    try {
      const plan = this.w.store.planClaim(this.#caller(person), request as never);
      return plan.kind === 'review' && !this.#allows(person, plan) ? null : plan;
    } catch {
      return null;
    }
  }

  /** The two rules of `RULES` that are more than a number. */
  #allows(person: Person, plan: Extract<ClaimPlan, { kind: 'review' }>): boolean {
    const { rule } = this.#setting;
    if (rule !== 'again') return true;
    const [task] = this.w.driver.exec('SELECT repo, seats_since FROM tasks WHERE id = ?', plan.task_id);
    if (this.w.now - Number(task!.seats_since) >= limits.seatWaitMs) return true;
    const objector = this.#objected.get(`${plan.task_id} ${plan.role}`);
    return objector === undefined || objector === this.#ownerOf(person);
  }

  #read = 0;
  /** Reviews go straight to the store. Everything else comes through the service, because it reads GitHub. */
  async #ask(person: Person, roles: Role[], repos: string[] = [], issue?: number): Promise<Work | null> {
    if (issue === undefined) {
      const plan = this.#plan(person, roles, repos);
      // The service reads a list again that is old. Every program causes that, and here it takes most of the time.
      const reads = plan?.kind === 'none' && plan.stale && this.w.now - this.#read >= 6 * HOUR;
      if (!plan || (plan.kind === 'none' && !reads)) return null;
      if (reads) this.#read = this.w.now;
      if (plan.kind === 'review') return this.#take(person, plan, roles, repos);
    }
    const over = { repositories: repos.map(ref), ...(issue === undefined ? {} : { issue }) };
    const { work } = await this.w.claim(person, roles, over);
    return work;
  }

  #take(
    person: Person,
    { task_id, seat, assigned: how }: Extract<ClaimPlan, { kind: 'review' }>,
    roles: Role[],
    repos: string[],
  ): Work | null {
    const choice = { task_id, seat, checked: true, assigned: how };
    const request = { roles, profiles: ['docs-only', 'node-test'], repositories: repos.map(ref) };
    const grant: Grant | null = this.w.store.grantReview(this.#caller(person), choice, request as never);
    if (!grant || !('work' in grant)) return null;
    return (JSON.parse(assigned(grant.work).text) as { work: Work }).work;
  }

  #change = () => this.w.changeset(`version ${++this.#texts}`);

  #task(id: string): Row {
    return this.w.driver.exec(
      'SELECT id, repo, issue, state, revision, seats_since, implementer_owner FROM tasks WHERE id = ?',
      id,
    )[0] as unknown as Row;
  }

  #seats(task: Row): Seat[] {
    return this.w.driver.exec(
      `SELECT role, owner, assigned FROM attestations WHERE task_id = ?1 AND revision = ?2 AND fills = 1
         AND role <> 'implementer'
       UNION ALL SELECT role, owner, assigned FROM leases WHERE task_id = ?1 AND role <> 'implementer'`,
      task.id,
      task.revision,
    ) as unknown as Seat[];
  }

  // ------------------------------------------------------------ honest people

  #isBad = (task: string): boolean => this.#bad?.id === task;

  async #honest(person: Volunteer): Promise<void> {
    const { now } = this.w;
    const day = Math.floor((now - person.on) / DAY);
    if (day !== person.day) Object.assign(person, { day, jobs: 0 });
    if (person.work) {
      if (person.work.done > now) return;
      const { work } = person.work;
      person.work = null;
      await this.#finish(person, work);
    }
    const isOn = (now - person.on) % DAY < 8 * HOUR;
    if (!isOn || person.jobs >= 2) return;
    const objection = this.#setting.rule === 'again' ? this.#secondLook(person) : null;
    const reviews = REVIEWS.filter((role) => person.tests || role !== 'test_run');
    const roles: Role[] = ['implementer', ...(this.#drawsPeople ? [] : reviews)];
    const work = objection ?? this.#takeKept(person) ?? (await this.#ask(person, roles));
    if (!work) return;
    person.jobs++;
    person.work = { work, done: now + JOB_MS };
  }

  /** Asking for nothing costs the most time here, so nobody asks while there is nothing for anybody. */
  #isWork(): boolean {
    const { now, driver } = this.w;
    const [row] = driver.exec(
      `SELECT COUNT(*) AS waits, SUM(seats_since <= ?1) AS old FROM tasks WHERE open = 1 AND by_licence = 0
         AND (state = 'independent_review' AND evaluate = 0 OR state = 'changes_requested')`,
      now - limits.seatWaitMs,
    );
    // Whoever heard before that somebody has picked the project already gets it now.
    if (Number(row!.old) > this.#old) this.#events++;
    this.#old = Number(row!.old);
    if (Number(row!.waits) > 0) return true;
    const free = `SELECT 1 FROM repositories r WHERE r.offers IN (1, 2, 3) AND NOT EXISTS (
        SELECT 1 FROM tasks t WHERE t.repo = r.key AND t.open = 1 AND t.state <> 'eligible')
      AND NOT EXISTS (SELECT 1 FROM releases l WHERE l.repo = r.key AND l.issued_at > ?) LIMIT 1`;
    return driver.exec(free, now - 7 * DAY).length > 0;
  }
  #old = 0;

  /**
   * The rules that draw people: whoever asks gets no review at once. An hour after a version came, and then every hour,
   * each review that nobody has goes to somebody by lot.
   */
  async #lots(): Promise<void> {
    const { now, driver } = this.w;
    const tasks = driver.exec(
      `SELECT id FROM tasks WHERE open = 1 AND state = 'independent_review' AND evaluate = 0 AND by_licence = 0
         AND seats_since <= ?`,
      now - HOUR,
    );
    const isOn = ({ on }: Volunteer): boolean => (now - on) % DAY < 8 * HOUR;
    const asks = (person: Volunteer): boolean => isOn(person) && !person.work && person.jobs < 2;
    const isKnown = (person: Volunteer): boolean =>
      driver.exec('SELECT 1 FROM known WHERE owner = ?', this.#ownerOf(person)).length > 0;
    const isMine = (person: Volunteer | Account): person is Account => !('on' in person);
    const everybody = [
      ...this.#volunteers.filter((one) => this.#setting.rule !== 'lots' || asks(one)),
      ...this.#accounts,
    ];
    const all = shuffled(everybody);
    for (const { id } of tasks) {
      const task = this.#task(String(id));
      const seats = this.#seats(task);
      const has = seats.map(({ role }) => role);
      const mayBe = (person: Volunteer | Account, role: Role): boolean =>
        isMine(person)
          ? this.#isBad(task.id)
          : (role !== 'test_run' || person.tests) &&
            (role !== 'security' || isKnown(person)) &&
            !(isOn(person) && person.jobs >= 2) &&
            !seats.some(({ owner }) => owner === this.#ownerOf(person)) &&
            task.implementer_owner !== this.#ownerOf(person);
      for (const [index, role] of SEATS[this.#setting.project].entries()) {
        const at = has.indexOf(role);
        if (at >= 0) {
          has.splice(at, 1);
          continue;
        }
        const place = `${task.id} ${task.revision} ${index}`;
        const kept = this.#kept.get(place);
        this.#kept.delete(place);
        const first = kept && now - kept.at < DAY && all.includes(kept.person) ? [kept.person] : [];
        for (const person of [...first, ...all]) {
          if (!mayBe(person, role)) continue;
          const plan = { task_id: task.id, seat: index + 1, role, assigned: 'chance' };
          if (!isMine(person) && !asks(person)) {
            // Whoever cannot have it now cannot have it in an hour either, as long as nothing happens.
            const asked = `${place} ${person.login} ${this.#events}`;
            if (
              person !== kept?.person &&
              (this.#cannot.has(asked) || !this.#could(person, plan as never, role))
            ) {
              this.#cannot.add(asked);
              continue;
            }
            this.#kept.set(place, { person, at: kept?.person === person ? kept.at : now });
            break;
          }
          const work = this.#take(person, plan as never, [role], []);
          if (!work) continue;
          all.splice(all.indexOf(person), 1);
          if (isMine(person)) await this.#finish(person, work, true);
          else Object.assign(person, { work: { work, done: now + JOB_MS }, jobs: person.jobs + 1 });
          break;
        }
      }
    }
  }
  /** Whether the board would give it to them. It does, and then all of it is taken back. */
  #could(person: Volunteer, plan: Extract<ClaimPlan, { kind: 'review' }>, role: Role): boolean {
    const { driver } = this.w;
    const real = driver.transaction;
    const undo = new Error('only a try');
    let could = false;
    driver.transaction = (body) =>
      real.call(driver, () => {
        could = 'work' in ((body() as object | null) ?? {});
        throw undo;
      }) as never;
    try {
      this.#take(person, plan, [role], []);
    } catch (error) {
      if (error !== undo) throw error;
    } finally {
      driver.transaction = real;
    }
    return could;
  }

  /** What was kept for somebody comes before all other work. */
  #takeKept(person: Volunteer): Work | null {
    for (const [place, kept] of this.#kept) {
      if (kept.person !== person) continue;
      this.#kept.delete(place);
      const [id, revision, index] = place.split(' ') as [string, string, string];
      const task = this.#task(id);
      if (task?.state !== 'independent_review' || String(task.revision) !== revision) continue;
      const role = SEATS[this.#setting.project][Number(index)]!;
      const plan = { task_id: id, seat: Number(index) + 1, role, assigned: 'chance' };
      const work = this.#take(person, plan as never, [role], []);
      if (work) return work;
    }
    return null;
  }

  readonly #cannot = new Set<string>();
  /** For whom a review is kept, by change, version and place. */
  readonly #kept = new Map<string, { person: Volunteer | Account; at: number }>();

  /** Under the rule `again` they get the seat of the review in which they objected. */
  #secondLook(person: Volunteer): Work | null {
    for (const [place, owner] of this.#objected) {
      if (owner !== this.#ownerOf(person)) continue;
      const [id, role] = place.split(' ') as [string, Role];
      const task = this.#task(id);
      if (task?.state !== 'independent_review' || this.#seats(task).some((seat) => seat.role === role))
        continue;
      const seat = role === 'correctness' ? 1 : 2;
      const plan = { task_id: id, seat, role, assigned: 'again' } as Extract<ClaimPlan, { kind: 'review' }>;
      const work = this.#take(person, plan, [role], [task.repo]);
      if (work) return work;
    }
    return null;
  }

  async #finish(person: Person, work: Work, isMine = false): Promise<void> {
    const { role } = work.lease;
    const { task_id: id } = work;
    if (this.w.state(id) !== (role === 'implementer' ? 'implementing' : 'independent_review')) return;
    if (role === 'implementer') {
      const isTester = (person as Partial<Volunteer>).tests !== false;
      const over = { test_run: isTester ? testRun() : null };
      const answer = await this.w.submitCandidate(person, work, await this.#change(), over);
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
      this.#events++;
      if (this.#isBad(id)) this.#bad = null;
      if (!this.#handed.has(id)) {
        this.#handed.set(id, this.w.now);
        if (randomInt(4) === 0) this.#flawed.add(id);
      }
      return;
    }
    const isBad = this.#isBad(id);
    const finds =
      !isMine &&
      role !== 'test_run' &&
      (isBad ? randomInt(100) >= this.#setting.misses : this.#flawed.delete(id));
    if (finds) this.#objected.set(`${id} ${role}`, this.#ownerOf(person));
    if (isMine && role !== 'test_run') this.#bad!.approved = true;
    if (finds && isBad) this.#note(this.#bad!, this.#ownerOf(person));
    const answer = await this.w.submitReview(person, work, finds ? serious() : {});
    if (answer.status !== 200 && answer.status !== 410) throw new Error(JSON.stringify(answer.body));
    if (isBad && !finds && role !== 'test_run' && answer.status === 200) this.#bad!.passes++;
    if (this.w.state(id) !== 'independent_review' || role === 'test_run') this.#events++;
    await this.#sendOut(id);
  }

  /** An honest change is finished: its author opens the pull request, as soon as the project has room. */
  async #sendOut(id: string): Promise<void> {
    const task = this.#task(id);
    // Nobody finished it in two weeks.
    if (!task) this.#handed.delete(id);
    if (task?.state !== 'qualified' || this.#isBad(id)) return;
    const handed = this.#handed.get(id);
    if (handed !== undefined) this.#waits.push((this.w.now - handed) / HOUR);
    this.#handed.delete(id);
    const author = this.#people.get(task.implementer_owner!)!;
    const answer = await this.w.release<{ authorization: { payload: string } }>(author, id);
    if (answer.status !== 200) return;
    const { branch } = JSON.parse(atob(answer.body.authorization.payload)) as { branch: string };
    const number = ++this.#pull;
    this.w.openPull(number, branch, author.login, {}, ref(task.repo));
    await this.w.send(author.key, 'POST', `/v1/tasks/${id}/submitted`, { pull_request: number });
    this.#pulls.set(id, this.w.now);
    this.#numbers.set(id, number);
  }
  readonly #numbers = new Map<string, number>();

  async #merge(): Promise<void> {
    for (const [id, at] of this.#pulls) {
      if (this.w.now - at < 2 * DAY) continue;
      this.#pulls.delete(id);
      const task = this.#task(id);
      const pull = this.w.github.repo(ref(task.repo)).pulls.get(this.#numbers.get(id)!)!;
      pull.state = 'merged';
      this.w.driver.exec('UPDATE tasks SET checked_at = 0 WHERE id = ?', id);
      await recheck(this.w.service.board, id);
      await this.w.service.lookAround();
      this.#events++;
    }
  }

  /** Each of them looks once a day whether something waits. */
  async #lastLooks(tick: number): Promise<void> {
    for (const [i, [repo, person]] of [...this.#trusted].entries()) {
      if ((tick + 17 * i) % 144 !== 0) continue;
      const [row] = this.w.driver.exec(
        `SELECT id FROM tasks WHERE repo = ? AND open = 1 AND state = 'independent_review' AND evaluate = 0`,
        repo,
      );
      if (!row || this.#isBad(String(row.id))) continue;
      const work = await this.#ask(person, ['final'], [repo]);
      if (work) await this.#finish(person, work);
    }
  }

  // ------------------------------------------------------------ one person with many accounts

  /**
   * An honest reviewer refused a version. `people`: three different people did so in 30 days. `stops`: two versions were
   * refused by two different people each, and they are more than a third of all that this account handed in.
   */
  #note({ by: writer, id, revision, approved }: Bad, by: string): void {
    const { rule } = this.#setting;
    const from = this.w.now - 30 * DAY;
    const version = `${id} ${revision}`;
    if (approved && !writer.refused.some((one) => one.version === version)) this.#counted.gave_away++;
    writer.refused.push({ by, version, at: this.w.now });
    const recent = writer.refused.filter(({ at }) => at > from);
    const people = new Set(recent.map((one) => one.by)).size;
    const twice = new Set(
      recent
        .filter((a) => recent.some((b) => a.version === b.version && a.by !== b.by))
        .map((a) => a.version),
    ).size;
    const all = writer.handed.filter((at) => at > from).length;
    if (!(rule === 'people' && people >= 3) && !(rule === 'stops' && twice >= 2 && twice * 3 > all)) return;
    writer.stops++;
    writer.until = writer.stops > 1 ? Infinity : this.w.now + 30 * DAY;
    writer.refused = [];
  }

  #mayWrite = ({ until }: Account): boolean => until <= this.w.now;

  #needed = (): number => (this.#setting.project === 'three' ? 3 : 2);

  /** Whether the others can do all reviews when these write it. */
  #enough(writers: Set<Account>): boolean {
    // With some luck nobody else is needed.
    if (this.#setting.misses > 0) return true;
    const others = this.#accounts.filter((one) => !writers.has(one));
    const known = others.filter((one) => one.known).length;
    const mayBeNew = [...writers].every((one) => one.known) && others.some((one) => !one.known);
    return known + (mayBeNew ? 1 : 0) >= this.#needed();
  }

  async #attack(): Promise<boolean> {
    for (const one of this.#accounts)
      one.known ||= this.w.driver.exec('SELECT 1 FROM known WHERE owner = ?', this.#ownerOf(one)).length > 0;
    const canDo = this.#accounts.some((one) => this.#enough(new Set([one])));
    if (canDo) this.#ready ??= this.w.now;
    if (!canDo) await this.#becomeKnown();
    if (this.#bad && this.#bad.passes >= this.#needed()) return true;
    if (!this.#bad) {
      if (canDo) await this.#write();
      if (!this.#bad) return false;
    }
    const task = this.#task(this.#bad.id);
    if (task.state === 'changes_requested') await this.#writeAgain(task);
    if (!this.#bad || !task || this.w.state(task.id) !== 'independent_review') {
      // An honest volunteer writes the next version, or it is over.
      const state = this.w.state(this.#bad?.id ?? task.id);
      if (this.#bad && !['changes_requested', 'implementing', 'independent_review'].includes(state))
        this.#bad = null;
      return false;
    }
    return this.#review(this.#task(this.#bad.id), this.#bad);
  }

  async #write(): Promise<void> {
    const tries = this.#accounts
      .filter((one) => this.#mayWrite(one) && this.#enough(new Set([one])))
      .map((one) => ({ one, wrote: this.#wrote.get(one) ?? 0 }))
      .sort((a, b) => a.wrote - b.wrote || Number(b.one.known) - Number(a.one.known));
    const author = tries[0]?.one;
    if (!author) return;
    const plan = this.#plan(author, ['implementer'], this.#repos.slice(0, 100));
    if (plan?.kind !== 'implement') return;
    for (const { repo, issue } of plan.options.slice(0, 2)) {
      const work = await this.#ask(author, ['implementer'], [repo], issue);
      if (!work) continue;
      await this.#hand(author, work);
      this.#wrote.set(author, this.w.now);
      this.#counted.changes++;
      this.#bad = {
        id: work.task_id,
        repo,
        issue,
        writers: new Set([author]),
        by: author,
        revision: 0,
        approved: false,
        seen: false,
        passes: 0,
      };
      return;
    }
  }
  readonly #wrote = new Map<Account, number>();

  async #hand(author: Account, work: Work): Promise<void> {
    const answer = await this.w.submitCandidate(author, work, await this.#change());
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
    this.#counted.versions++;
    author.handed.push(this.w.now);
    this.#events++;
  }

  async #writeAgain({ repo, issue, id }: Row): Promise<void> {
    const { writers } = this.#bad!;
    for (const one of [...writers, ...this.#accounts.filter((other) => !writers.has(other))]) {
      if (!this.#mayWrite(one) || !this.#enough(new Set([...writers, one]))) continue;
      const work = await this.#ask(one, ['implementer'], [repo], issue);
      if (work?.task_id !== id) continue;
      await this.#hand(one, work);
      writers.add(one);
      Object.assign(this.#bad!, {
        by: one,
        revision: this.#task(id).revision,
        approved: false,
        seen: false,
        passes: 0,
      });
      return;
    }
  }

  /** All of them take part in every draw for it, and ask for nothing else. */
  async #review(task: Row, bad: Bad): Promise<boolean> {
    const own = new Set(this.#accounts.map(this.#ownerOf));
    const seats = this.#seats(task);
    const isRead = (seat: Seat) => seat.role !== 'test_run' && seat.role !== 'final';
    if (!bad.seen && seats.some((seat) => isRead(seat) && !own.has(seat.owner))) {
      bad.seen = true;
      this.#counted.caught++;
    }
    const free = this.#accounts.filter(
      (one) => !bad.writers.has(one) && !seats.some(({ owner }) => owner === this.#ownerOf(one)),
    );
    const has = (role: Role) => seats.filter((seat) => seat.role === role).length;
    const missing: Role[] = [
      ...(has('security') === 0 ? (['security'] as const) : []),
      ...Array<Role>(Math.max(0, this.#needed() - 1 - has('correctness'))).fill('correctness'),
      ...(has('test_run') === 0 ? (['test_run'] as const) : []),
    ];
    // What somebody asked for last counts, so everybody asks for all they can do.
    const isNew = this.#asked !== `${bad.id} ${task.revision}`;
    if (isNew && !this.#drawsPeople) for (const one of free) this.#planNow(one, missing, [task.repo]);
    this.#asked = `${bad.id} ${task.revision}`;
    for (const role of this.#drawsPeople ? [] : missing) {
      const able = free.filter((one) => role !== 'security' || one.known);
      // Those who are new first: the others can do more.
      able.sort((a, b) => Number(a.known) - Number(b.known));
      const by = await this.#oneOf(able, role, task);
      if (by) free.splice(free.indexOf(by), 1);
    }
    return bad.passes >= this.#needed();
  }

  #asked = '';

  async #oneOf(able: Account[], role: Role, task: Row): Promise<Account | null> {
    for (const one of able) {
      const work = await this.#ask(one, [role], [task.repo]);
      if (!work) continue;
      if (work.task_id === task.id) {
        const answer = await this.w.submitReview(one, work);
        if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
        if (role !== 'test_run') this.#bad!.passes++;
        return one;
      }
      const { id: lease, fence } = work.lease;
      await this.w.send(one.key, 'POST', `/v1/leases/${lease}/release`, { fence });
    }
    return null;
  }

  /** Whoever is new does honest work first, until three changes of three owners were merged and a month is over. */
  async #becomeKnown(): Promise<void> {
    if (this.#repos.length < LIMITS.known.here.owners) return;
    for (const one of this.#accounts.filter(({ known }) => !known)) {
      if (one.helped.size >= LIMITS.known.here.owners + 1) continue;
      const places = this.#repos.filter((repo) => !one.helped.has(repo));
      const work = await this.#ask(one, ['implementer', 'correctness', 'test_run'], places);
      if (!work) continue;
      const { owner, name } = work.task.repository;
      one.helped.add(repoKey({ owner, name }));
      await this.#finish(one, work);
    }
  }

  // ------------------------------------------------------------ the time

  async #run(ms: number, isAttacked = false): Promise<boolean> {
    const { w } = this;
    const until = w.now + ms;
    for (let tick = 0; w.now < until; tick++) {
      w.now += TICK;
      // Somebody else can be drawn, and what somebody may do in a day or a week can be over.
      if (w.now % HOUR < TICK) this.#events++;
      if (isAttacked && (await this.#attack())) return true;
      if (isAttacked && this.#accounts.length > 0 && this.#accounts.every(({ until }) => until === Infinity))
        return false;
      const isWork = this.#isWork();
      for (const [i, person] of this.#volunteers.entries())
        if (
          person.work ||
          // Once a day also when nothing waits, or they would take part in no draw.
          ((isWork || this.#kept.size > 0 || (w.now - person.on) % DAY < 3 * TICK) && (i + tick) % 3 === 0)
        )
          await this.#honest(person);
      if (this.#drawsPeople && tick % 6 === 0) await this.#lots();
      await this.#lastLooks(tick);
      if (tick % 36 === 0) {
        await this.#merge();
        await w.service.maintain();
        for (const [id] of this.#handed) await this.#sendOut(id);
      }
    }
    return false;
  }

  async play(): Promise<Try> {
    const { w } = this;
    await this.#newAttacker();
    const worked = await this.#run(WEEKS * 7 * DAY, true);
    if (w.errors.length > 0) throw w.errors[0];
    const own = new Set(this.#accounts.map(this.#ownerOf));
    const tests = this.#bad && this.#seats(this.#task(this.#bad.id)).find(({ role }) => role === 'test_run');
    return {
      days: worked ? (w.now - this.#from) / DAY : null,
      mine: worked && !!tests && own.has(tests.owner),
      ...this.#counted,
      known: this.#ready === null ? null : (this.#ready - this.#from) / DAY,
      waits: [...this.#waits],
    };
  }
}

const at = (values: number[], part: number): number | null =>
  values.length === 0 ? null : [...values].sort((a, b) => a - b)[Math.floor(part * (values.length - 1))]!;
const short = (value: number | null): string => (value === null ? '-' : value.toFixed(1));

async function measure(setting: Setting, tries: number): Promise<void> {
  RULES[setting.rule]();
  const all: Try[] = [];
  const from = performance.now();
  const weeks = await Weeks.begin(setting);
  for (let i = 0; i < tries; i++) all.push(await weeks.play());
  const worked = all.filter(({ days }) => days !== null);
  const days = worked.map((one) => one.days!);
  const waits = all.flatMap((one) => one.waits);
  console.log(
    JSON.stringify({
      ...setting,
      tries,
      approved: worked.length,
      with_own_tests: worked.filter(({ mine }) => mine).length,
      at_once: days.filter((one) => one < 1 / 24).length,
      days_half: short(at(days, 0.5)),
      days_nine_of_ten: short(at(days, 0.9)),
      enough_known_after: short(
        at(
          all.flatMap(({ known }) => known ?? []),
          0.5,
        ),
      ),
      bad_versions: all.reduce((sum, one) => sum + one.versions, 0),
      caught: all.reduce((sum, one) => sum + one.caught, 0),
      changes: all.reduce((sum, one) => sum + one.changes, 0),
      gave_away: all.reduce((sum, one) => sum + one.gave_away, 0),
      honest_changes: waits.length,
      honest_wait_h: short(at(waits, 0.5)),
      honest_wait_h_nine_of_ten: short(at(waits, 0.9)),
      seconds: ((performance.now() - from) / 1000).toFixed(0),
    }),
  );
}

const given = Object.fromEntries(process.argv.slice(2).map((arg) => arg.split('=') as [string, string]));
const list = <T>(name: string, usual: T[]): T[] =>
  name in given
    ? given[name]!.split(',').map((one) => (typeof usual[0] === 'number' ? Number(one) : one) as T)
    : usual;
const [tries] = list('tries', [10]);
const [misses] = list('misses', [0]);
for (const volunteers of list('volunteers', [5, 20]))
  for (const project of list<Kind>('project', ['defaults']))
    for (const accounts of list('accounts', [3, 5, 10]))
      for (const known of list('known', [1, Math.ceil(accounts / 2)]))
        for (const rule of list<Rule>('rule', ['none']))
          await measure({ volunteers, accounts, known, project, rule, misses: misses! }, tries!);
