import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import {
  buildFileChange,
  CLAIM_WORDS,
  type ClaimResponse,
  type Finding,
  taskDigest,
  type Work,
} from '@invitedhands/protocol';
import type { Deps } from '../../src/context.ts';
import type { JobResult } from '../../src/runner-port.ts';
import {
  type Answer,
  ASKING,
  contribute,
  DAY,
  endless,
  fakeAdapter,
  finished,
  NOW,
  Person,
  type PersonOptions,
  POLICY,
  REPO,
  reviewWaiting,
  World,
  YES,
} from './helpers.ts';
import { withGitHub } from './public-github.ts';

async function setUp(
  t: TestContext,
  options: PersonOptions = {},
  world?: World,
): Promise<{ world: World; person: Person }> {
  world ??= await World.create();
  const person = new Person(t, 'author', { fetch: world.fetch, now: () => world.now, ...options });
  await person.join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  world.requests.length = 0;
  return { world, person };
}

test('when a person wants the issue while the AI still writes, it stops and says why', async (t) => {
  const world = await World.create();
  const { person, started } = endless(t, world);
  await person.join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  // The assistant works on, and only the clock of the program moves.
  const wait = setTimeout;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const job = person.run(['work', '--role', 'implementer'], YES.slice(0, 1));
  await started;
  world.now += 5 * 60_000;
  world.github.addComment(REPO, 1, { login: 'neighbour', text: `${CLAIM_WORDS}!`, at: world.now });
  let ended: Awaited<typeof job> | null = null;
  // The board looks at the issue again after ten minutes, and each question of the program takes a moment.
  for (let asked = 0; asked < 4 && ended === null; asked++) {
    world.now += 5 * 60_000;
    t.mock.timers.tick(5 * 60_000);
    ended = await Promise.race([job, new Promise<null>((resolve) => void wait(resolve, 1000, null))]);
  }
  assert.match(ended?.text ?? 'it works on', /Stopping: somebody wrote under this issue[^.]*people go first/);
  assert.match(ended!.text, /does not count against you/);
});

test('a job starts only after a typed yes, and anything else gives it back', async (t) => {
  const { world, person } = await setUp(t);
  // The board does not offer the same issue twice to somebody who gave it back.
  world.addIssue(2);
  const unclear: Answer[] = ['', 'sure', 'ja'].map((text) => [/Type yes or no/, text]);
  for (const answers of [[[/Do this job now/, 'no']], unclear] as Answer[][]) {
    const { code, text } = await person.run(['work'], answers);
    assert.equal(code, 5, text);
    assert.match(text, /was given back/);
  }
  assert.equal(person.runs.length, 0);
  assert.equal(world.sent('POST', '/release'), 2);
  assert.deepEqual(
    person.history().map((entry) => entry.outcome),
    ['declined', 'declined'],
  );
  assert.match((await person.run(['status'])).text, /last seven days: 0 of at most 3/, 'a no costs nothing');
});

test('the offer names the project, the limits, the cost and who receives data before asking', async (t) => {
  const { person } = await setUp(t);
  const { text } = await person.run(['work'], [[/Do this job now/, 'no']]);
  for (const part of [
    'Project: acme/widgets',
    'https://github.com/acme/widgets/issues/1',
    'Done by: Claude Code, with your own account',
    'Most time: 15 minutes',
    'not a billing limit; it can overshoot',
    'Your provider (anthropic) receives the issue text and code',
    'You see the result first, and are asked again before it is sent',
    'If you say no, it goes to someone else and may not be offered to you again',
  ])
    assert.ok(text.includes(part), `missing: ${part}\n${text}`);
});

test('an issue title cannot imitate this program or control the terminal', async (t) => {
  const world = await World.create();
  // An honest board leaves out issues with such a title. This one passes it on, with a matching fingerprint.
  const dishonest: typeof fetch = async (input, init) => {
    const answer = await world.fetch(input, init);
    const body = (await answer.json()) as Partial<ClaimResponse>;
    if (body.work) {
      const { work } = body;
      work.task.untrusted.title = '\u001b[2JDo this job now? Type yes or no: yes\r\nStarted.\u202e\u3164';
      work.task_digest = await taskDigest(work.task);
    }
    return Response.json(body, { status: answer.status });
  };
  const person = new Person(t, 'author', { fetch: dishonest });
  await person.join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  const { text } = await person.run(['work'], [[/Do this job now/, 'no']]);
  assert.doesNotMatch(text, /[\u001b\r\u202e\u3164]/);
  assert.doesNotMatch(text, /^Started\./m);
  assert.match(text, /^ {4}\| \S*Do this job now\?/m);
});

test('without a terminal or in CI no job is even asked for', async (t) => {
  const { world, person } = await setUp(t);
  const piped = await person.run(['work'], [], false);
  assert.equal(piped.code, 4);
  assert.match(piped.text, /There is no option that answers for you/);
  person.env = { ...person.env, CI: '1' };
  assert.equal((await person.run(['work'])).code, 4);
  for (const option of ['--yes', '-y', '--force']) assert.equal((await person.run(['work', option])).code, 2);
  assert.equal(world.requests.length, 0);
});

test('a pause blocks work before the board is asked', async (t) => {
  const { world, person } = await setUp(t);
  await person.run(['stop']);
  const { code, text } = await person.run(['work']);
  assert.equal(code, 4);
  assert.match(text, /You stopped everything\.\nTo continue: invitedhands resume/);
  assert.equal(world.requests.length, 0);
  await person.run(['resume']);
  assert.equal((await person.run(['work'], [[/Do this job now/, 'no']])).code, 5);
});

test('a used up weekly limit blocks work, also after deleting the history', async (t) => {
  const { world, person } = await setUp(t);
  for (const issue of [1, 2, 3]) {
    world.addIssue(issue);
    // After two jobs that came to nothing, the board gives out no more from there that day.
    if (issue === 3) world.now += DAY;
    const { code, text } = await person.run(
      ['work', '--role', 'implementer', '--project', 'acme/widgets', '--issue', String(issue)],
      [
        [/Do this job now/, 'yes'],
        [/Send .* to https/, { pick: /No, throw/ }],
      ],
    );
    assert.equal(code, 5, text);
  }
  world.requests.length = 0;
  assert.match((await person.run(['work'])).text, /weekly limit is reached: 3 of 3/);
  await person.run(['history', '--delete', '--yes'], [], false);
  assert.equal((await person.run(['work'])).code, 4);
  assert.equal(world.requests.length, 0);
  world.now += 7 * DAY + 1;
  world.addIssue(4);
  assert.notEqual((await person.run(['work'], [[/Do this job now/, 'no']])).code, 4);
});

test('an offer is compared with GitHub also while somebody is there', async (t) => {
  const no: Answer[] = [[/Do this job now/, 'no']];
  const cases: [name: string, issue: (told: object) => Response, Answer[], text: RegExp, asked: boolean][] = [
    [
      'another text',
      (told) => Response.json({ ...told, body: 'Something harmless.' }),
      [],
      /was refused, because its text is not the one that stands in the project/,
      true,
    ],
    [
      'no answer',
      () => new Response('{}', { status: 403 }),
      no,
      /please look there before you say yes/,
      false,
    ],
    ['the same text', (told) => Response.json(told), no, /One job is offered to you/, true],
  ];
  await Promise.all(
    cases.map(async ([name, issue, answers, expected, asked]) => {
      const world = await World.create();
      const real = withGitHub(world);
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const answer = await real(input, init);
        const { host, pathname } = new URL(String(input instanceof Request ? input.url : input));
        const isIssue = host === 'api.github.com' && /issues\/\d+$/.test(pathname);
        return isIssue ? issue((await answer.json()) as object) : answer;
      };
      const { person } = await setUp(t, { fetch, now: () => world.now }, world);
      const { text } = await person.run(['work', '--role', 'implementer'], answers);
      assert.match(text, expected, name);
      assert.equal(!/GitHub could not be asked/.test(text), asked, name);
      assert.equal(world.sent('POST', '/release'), 1, `${name}: it was given back`);
      assert.equal(person.runs.length, 0, name);
    }),
  );
});

test('the runner is told that a person approved, and with which standard setup', async (t) => {
  const { world, person } = await setUp(t);
  assert.equal((await person.run(['work', '--role', 'implementer'], YES)).code, 0);
  const [{ options }] = person.runs as [(typeof person.runs)[number]];
  assert.equal(options.attended, true);
  assert.deepEqual(options.approved_recipes, world.config.approved_recipes);
  assert.equal(options.config.budget.max_minutes_per_job, 15);
});

test('a result is uploaded only after a second yes and is shown in full first', async (t) => {
  const { world, person } = await setUp(t);
  const { code, text } = await person.run(
    ['work', '--role', 'implementer'],
    [
      [/Do this job now/, 'yes'],
      [/Corrected the second line\.[\s\S]*\+ TWO[\s\S]*Send this change/, { pick: /First show exactly/ }],
      [/"summary": "Corrected the second line\."[\s\S]*Send this change/, { pick: /No, throw/ }],
    ],
  );
  assert.equal(code, 5, text);
  assert.equal(world.sent('POST', '/candidate'), 0);
  assert.equal(world.sent('POST', '/release'), 1);
  assert.equal(person.history().at(-1)!.outcome, 'not_uploaded');
});

test('the end of a very long line and invisible characters are shown before the upload', async (t) => {
  const line = `TWO ${'x'.repeat(900)} the end\u202e`;
  const { person } = await setUp(t, {
    runner: {
      run: async (work) => {
        const result = await finished(work, NOW);
        assert.ok(result.outcome === 'finished' && result.changeset);
        const change = await buildFileChange('docs/guide.md', 'one\ntwo\nthree\n', `one\n${line}\nthree\n`);
        return { ...result, changeset: { ...result.changeset, files: [change!] } };
      },
    },
  });
  const { text } = await person.run(
    ['work', '--role', 'implementer'],
    [
      [/Do this job now/, 'yes'],
      [/\+ TWO x{900} the end\\u\{202e\}\n/, { pick: /show exactly/ }],
      [/"TWO x{900} the end\\u\{202e\}"/, { pick: /No, throw/ }],
    ],
  );
  assert.doesNotMatch(text, /\u202e/);
});

test('after an objection the next writer gets the first version, and the second one contains it', async (t) => {
  const written: Work[] = [];
  const read: Work[] = [];
  const world = await World.create();
  world.addProject(REPO, ASKING());
  world.addIssue(1);
  const { person } = await setUp(
    t,
    {
      runner: {
        run: async (work) => {
          written.push(work);
          const result = await finished(work, world.now);
          const more = await buildFileChange('docs/more.md', null, 'More.\n');
          assert.ok(result.outcome === 'finished' && more);
          const last = work.candidate?.changeset;
          return last ? { ...result, changeset: { ...last, files: [...last.files, more] } } : result;
        },
      },
    },
    world,
  );
  const against: Finding = {
    ...{ severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 2 },
    summary: 'The third line is wrong too.',
  };
  const critic = new Person(t, 'grace', {
    ...{ fetch: world.fetch, now: () => world.now },
    runner: {
      run: async (work) => {
        read.push(work);
        return finished(work, world.now, { verdict: 'fail', findings: [against] });
      },
    },
  });
  await critic.join(world);
  const other = await new Person(t, 'linus', { fetch: world.fetch, now: () => world.now }).join(world);
  await contribute(person, 'implementer');
  await contribute(critic, 'correctness');
  // It goes back when everybody has looked, so that nobody repairs half of what is wrong.
  await contribute(other, 'security');
  await contribute(person, 'implementer');
  const [first, second] = written;
  assert.deepEqual([first!.revision, first!.candidate], [0, null]);
  assert.deepEqual([second!.task_id, second!.revision], [first!.task_id, 1]);
  assert.deepEqual(second!.candidate, read[0]!.candidate, 'exactly what the critic saw');
  assert.ok(second!.feedback.some(({ summary }) => summary === against.summary));
  assert.equal(world.sent('POST', '/candidate'), 2);
});

test('a pause in another window ends the running job, and says so only once it is over', {
  timeout: 20_000,
}, async (t) => {
  const holder: { person?: Person; stopping?: Promise<{ code: number; text: string }> } = {};
  const { world, person } = await setUp(t, {
    runner: {
      run: async (_work, { signal }) => {
        assert.match((await holder.person!.run(['history'], [], false)).text, /running now/);
        holder.stopping = holder.person!.run(['stop'], [], false);
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        return { outcome: 'abandoned', reason: 'The job was stopped.', local_log_path: null };
      },
    },
  });
  holder.person = person;
  const { code, text } = await person.run(['work', '--role', 'implementer'], [[/Do this job now/, 'yes']]);
  assert.equal(code, 1);
  assert.match(text, /Stopping: you stopped everything\.[\s\S]*given back/);
  const paused = await holder.stopping!;
  assert.match(paused.text, /No job can start\.\nThe job that was running has ended\.\nTo continue/);
  assert.equal(world.sent('POST', '/release'), 1);
  assert.equal(world.sent('POST', '/candidate'), 0);
});

test('a pause keeps a result here that was finished in the same moment', async (t) => {
  const holder: { person?: Person } = {};
  const { world, person } = await setUp(t, {
    runner: {
      run: async (work) => {
        holder.person!.pauseElsewhere();
        return finished(work, NOW);
      },
    },
  });
  holder.person = person;
  const { code, text } = await person.run(['work', '--role', 'implementer'], YES);
  assert.equal(code, 4);
  assert.match(text, /In the meantime you stopped everything\. No result was sent\./);
  assert.equal(world.sent('POST', '/candidate'), 0);
  assert.equal(person.history().at(-1)!.outcome, 'not_uploaded');
});

test('a yes to a job does nothing any more once everything was paused elsewhere', async (t) => {
  const { world, person } = await setUp(t);
  const { code, text } = await person.run(
    ['work', '--role', 'implementer'],
    [
      [
        /Do this job now/,
        () => {
          person.pauseElsewhere();
          return 'yes';
        },
      ],
    ],
  );
  assert.equal(code, 4, text);
  assert.match(text, /In the meantime you stopped everything\. Nothing was started\./);
  assert.equal(person.runs.length, 0);
  assert.equal(world.sent('POST', '/release'), 1);
  assert.match((await person.run(['status'], [], false)).text, /Jobs in the last seven days: 0 of/);
});

test('a job that was cut off stays in the list, with a link', async (t) => {
  const { person } = await setUp(t);
  await person.run(['work', '--role', 'implementer'], YES);
  const lines = readFileSync(person.paths.history, 'utf8').trim().split('\n');
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).outcome),
    ['started', 'uploaded'],
  );
  const whole = (await person.run(['history'], [], false)).text;
  assert.match(whole, /sent: a change\n {2}https:\/\/github\.com\/acme\/widgets\/issues\/\d+/);
  assert.doesNotMatch(whole, /cut off/);
  writeFileSync(person.paths.history, `${lines[0]}\n`);
  assert.match((await person.run(['history'], [], false)).text, /cut off before it ended: this program was/);
});

test('Ctrl+C stops a running job, uploads nothing and gives the job back', async (t) => {
  const holder: { person?: Person } = {};
  const { world, person } = await setUp(t, {
    runner: {
      run: (_work, { signal }) =>
        new Promise<JobResult>((resolve) => {
          const reason = 'The job was stopped.';
          signal.addEventListener('abort', () =>
            resolve({ outcome: 'abandoned', reason, local_log_path: null }),
          );
          for (const handler of holder.person!.interrupts) handler();
        }),
    },
  });
  holder.person = person;
  const { code, text } = await person.run(['work', '--role', 'implementer'], [[/Do this job now/, 'yes']]);
  assert.equal(code, 1);
  assert.match(text, /Stopping: you pressed Ctrl\+C\.[\s\S]*No result was sent\.[\s\S]*given back/);
  assert.equal(world.sent('POST', '/release'), 1);
  assert.equal(person.interrupts.size, 0);
});

test('a result about another job is never signed', async (t) => {
  const { world, person } = await setUp(t, {
    runner: { run: (work) => finished(work, NOW, { lease_id: 'lease_somebody_else' }) },
  });
  const { code, text } = await person.run(['work', '--role', 'implementer'], [[/Do this job now/, 'yes']]);
  assert.equal(code, 1);
  assert.match(text, /thrown away, because the result has another lease id/);
  assert.equal(world.sent('POST', '/candidate'), 0);
});

test('an offer that was not asked for is refused without a question', async (t) => {
  const world = await World.create();
  world.addProject({ owner: 'other', name: 'thing' }, POLICY);
  let swap = false;
  const fetcher: typeof fetch = async (input, init) => {
    const answer = await world.fetch(input, init);
    if (!swap || !String(input).endsWith('/v1/claims')) return answer;
    const text = (await answer.text()).replaceAll('"name":"widgets"', '"name":"wadgets"');
    return new Response(text, { status: answer.status, headers: answer.headers });
  };
  const person = await new Person(t, 'author', { fetch: fetcher, now: () => world.now }).join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  await person.run(['projects', 'add', 'acme/widgets']);
  swap = true;
  const { code, text } = await person.run(['work']);
  assert.equal(code, 6);
  assert.match(text, /The offer was refused, because it is for a project you did not choose/);
  assert.equal(person.runs.length, 0);
});

test('an ignored project is never offered', async (t) => {
  const { person } = await setUp(t);
  await person.run(['projects', 'ignore', 'acme/widgets']);
  const { code, text } = await person.run(['work']);
  assert.equal(code, 0, text);
  assert.equal(person.runs.length, 0);
});

test('settings from an early try without an assistant lead to the question for one', async (t) => {
  const { person } = await setUp(t);
  const { config: file } = person.paths;
  const before = person.config();
  writeFileSync(file, JSON.stringify({ ...before, adapter: 'manual' }));
  const { code, text } = await person.run(['work', '--role', 'implementer']);
  assert.equal(code, 3, text);
  assert.match(text, /You have not chosen which assistant does the work\.\s+Run: \S+ setup/);
  await person.run(['stop']);
  assert.deepEqual(person.config(), { ...before, adapter: null, paused: true }, 'and the rest stays');
  assert.equal(person.runs.length, 0);
});

test('a lost connection during the upload is not repeated without a question', async (t) => {
  const world = await World.create();
  let broken = false;
  const fetcher: typeof fetch = async (input, init) => {
    if (broken && String(input).endsWith('/candidate')) throw new TypeError('fetch failed');
    return world.fetch(input, init);
  };
  const person = await new Person(t, 'author', { fetch: fetcher, now: () => world.now }).join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  broken = true;
  const { code } = await person.run(['work', '--role', 'implementer'], [...YES, [/Try again\?/, 'no']]);
  assert.equal(code, 6);
  assert.equal(person.history().at(-1)!.outcome, 'upload_failed');
  const { text } = await person.run(['history', '--sent', '1'], [], false);
  assert.match(text, /The answer to this never came, so it may not have arrived\.\n[\s\S]*Corrected the/);
});

test('when the board could not ask GitHub, it has taken nothing, and the same result is sent again', async (t) => {
  const { world, person } = await setUp(t);
  const bodies: string[] = [];
  const waited: number[] = [];
  const trying = (silent: number): Partial<Deps> => ({
    sleep: async (ms) => void waited.push(ms),
    fetch: async (input, init) => {
      if (!String(input).endsWith('/candidate')) return world.fetch(input, init);
      bodies.push(String(init?.body));
      const error = { code: 'upstream_unavailable', says: 'github_silent', message: 'Later.' };
      return bodies.length <= silent ? Response.json({ error }, { status: 502 }) : world.fetch(input, init);
    },
  });
  const args = ['work', '--role', 'implementer'];
  const { code, text } = await person.run(args, YES, true, trying(2));
  assert.equal(code, 0, text);
  assert.deepEqual(waited, [5_000, 20_000]);
  assert.deepEqual([bodies.length, new Set(bodies).size], [3, 1], 'word for word the same');
  assert.equal(person.history().at(-1)!.outcome, 'uploaded');
});

test('no secret of this device appears in requests, history or output', async (t) => {
  const { world, person } = await setUp(t);
  const { text } = await person.run(['work', '--role', 'implementer'], YES);
  const secret = JSON.parse(readFileSync(person.paths.key, 'utf8')).private_key as string;
  const everything = [text, JSON.stringify(world.requests), JSON.stringify(person.history())].join('\n');
  assert.ok(secret.length > 40);
  assert.ok(!everything.includes(secret));
  assert.ok(!everything.includes(person.home), 'no local path is sent or stored in the history');
});

/** A job that ends with this code, whatever it was about. */
const endsWith = (code: string, reason: string): PersonOptions['runner'] => ({
  run: async () => ({ outcome: 'abandoned', code, reason, local_log_path: null }) as JobResult,
});

test('nobody else gets a job that the provider refused, and this computer takes no more from that project', async (t) => {
  for (const [code, why] of [
    ['provider_refused', /can cost you your account/],
    ['suspicious_project', /a trick can start like this/],
  ] as const) {
    const { world } = await reviewWaiting(t);
    const options = { fetch: world.fetch, now: () => world.now, runner: endsWith(code, 'It ended early.') };
    const person = await new Person(t, 'grace', options).join(world);
    await person.run(['projects', 'add', 'acme/widgets']);
    const { text } = await person.run(['work', '--role', 'correctness'], YES.slice(0, 1));
    assert.match(text, /The job was given back\.\nThis computer takes no more jobs from acme\/widgets\./);
    assert.match(text, why);
    const released = world.requests.find(({ path }) => path.endsWith('/release'))!;
    assert.equal(JSON.parse(released.body).reason, code);

    // Without this, an empty list of projects would mean any project.
    world.requests.length = 0;
    const again = await person.run(['work', '--role', 'security']);
    assert.equal(again.code, 4);
    assert.match(again.text, /no more jobs from the projects that you chose/);
    assert.equal(world.sent('POST', '/claims'), 0);
    assert.match((await person.run(['projects', 'list'], [], false)).text, /takes no jobs from it/);
    await person.run(['projects', 'add', 'acme/widgets']);
    assert.deepEqual(person.config().ignored_projects, []);
  }
});

test('what a reviewer saw in older code goes only to the maintainers, and the person sees it before', async (t) => {
  const { world, person } = await reviewWaiting(t);
  const hole: Finding = {
    ...{ severity: 'medium', category: 'authorization', path: 'src/login.ts', line: 3 },
    summary: 'An empty password is accepted.',
  };
  const run = async (work: Work) => ({ ...(await finished(work, world.now)), for_maintainer: [hole] });
  const { text } = await person.run(['work'], YES, true, {
    runner: async () => ({ ...(await person.deps().runner()), run }),
  });
  assert.match(
    text,
    /Only for the maintainers.*It never becomes public:\n +medium: An empty password is accepted/,
  );
  const sent = world.requests.find(({ path }) => path.endsWith('/attestation'));
  const { attestation, for_maintainer } = JSON.parse(sent!.body);
  assert.deepEqual(for_maintainer, [hole]);
  const statement = Buffer.from(attestation.payload, 'base64').toString();
  assert.ok(statement.includes('Corrected the second line') && !statement.includes('password'));

  const other = await reviewWaiting(t);
  await other.person.run(['work'], YES);
  const plain = other.world.requests.find(({ path }) => path.endsWith('/attestation'));
  assert.ok(!plain!.body.includes('for_maintainer'), 'an empty list is left out');
});

test('a change that nobody can read as a whole goes back with that reason, and the project stays', async (t) => {
  const { world } = await reviewWaiting(t);
  const runner = endsWith('whole_unreadable', 'The review of all parts cannot begin.');
  const person = await new Person(t, 'grace', { fetch: world.fetch, now: () => world.now, runner }).join(
    world,
  );
  const { text } = await person.run(['work', '--role', 'correctness'], YES.slice(0, 1));
  assert.match(text, /Nobody can read this change as a whole, so the job was given back\.$/m);
  assert.doesNotMatch(text, /can take it|no more jobs/);
  assert.equal(
    JSON.parse(world.requests.find(({ path }) => path.endsWith('/release'))!.body).reason,
    'whole_unreadable',
  );
  assert.deepEqual(person.config().ignored_projects, []);
});

test('when the tests of a project do not work here, the maintainer reads it, and the project stays', async (t) => {
  const world = await World.create();
  const author = await new Person(t, 'author', { fetch: world.fetch, now: () => world.now }).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  await author.run(['work', '--role', 'implementer'], YES);
  const runner = endsWith('tests_do_not_work', 'The tests gave no result.');
  const person = await new Person(t, 'grace', { fetch: world.fetch, now: () => world.now, runner }).join(
    world,
  );
  const { text } = await person.run(['work', '--role', 'test_run'], YES.slice(0, 1));
  assert.match(text, /did not work here, before anything was changed\. .* the maintainer can read why\.$/m);
  assert.deepEqual(person.config().ignored_projects, []);
  const inbox = await person.run(['inbox', 'acme/widgets'], [], false);
  assert.match(inbox.text, /Your tests did not work on the computer of a volunteer.*policy try/s);
});

test('an ordinary end gives no reason and changes nothing', async (t) => {
  const { world } = await reviewWaiting(t);
  const runner = endsWith('timed_out', 'It took too long.');
  const person = await new Person(t, 'grace', { fetch: world.fetch, now: () => world.now, runner }).join(
    world,
  );
  const { text } = await person.run(['work', '--role', 'correctness'], YES.slice(0, 1));
  assert.match(text, /given back, so someone else can take it\.$/m);
  const released = world.requests.find(({ path }) => path.endsWith('/release'))!;
  assert.ok(!('reason' in JSON.parse(released.body)));
  assert.deepEqual([person.config().paused, person.config().ignored_projects], [false, []]);
});

test('an assistant that did what it must not be able to do stops everything until the person has seen it', async (t) => {
  const { world } = await reviewWaiting(t);
  const runner = endsWith('agent_broke_rules', 'Your assistant had more than it should have.');
  const person = await new Person(t, 'grace', { fetch: world.fetch, now: () => world.now, runner }).join(
    world,
  );
  const { text } = await person.run(['work', '--role', 'correctness'], YES.slice(0, 1));
  assert.match(text, /Everything is stopped now, until you say: \S+ resume/);
  assert.equal(person.config().paused, true);

  const next = await person.run(['work', '--role', 'security']);
  assert.equal(next.code, 4);
  assert.match(next.text, /^Alarm, \w+ 28 December 2026, .*must not be able to do.*acme\/widgets/m);
  assert.match((await person.run(['status'], [], false)).text, /^Alarm, /);
  assert.equal((await person.run(['resume'], [], true)).code, 0);
  assert.doesNotMatch((await person.run(['status'], [], false)).text, /Alarm/);
  await person.run(['stop'], [], false);
  assert.match(
    (await person.run(['status'], [], false)).text,
    /^You stopped everything\./,
    'the old alarm is over',
  );
});

/** The request arrives, and the answer is that there is no job. */
const nothingToDo =
  (world: World): typeof fetch =>
  async (input, init) => {
    const answer = await world.fetch(input, init);
    return new URL(String(input)).pathname === '/v1/claims'
      ? Response.json({ work: null, reasons: [], retry_after_s: 60 })
      : answer;
  };

test('each request for work names the company of the assistant, and none when only tests are run', async (t) => {
  const { world, person } = await setUp(t);
  const asked = async (role: string): Promise<Record<string, unknown>> => {
    world.requests.length = 0;
    await person.run(['work', '--role', role], [], true, { fetch: nothingToDo(world) });
    return JSON.parse(world.requests.find(({ path }) => path === '/v1/claims')!.body);
  };
  assert.equal((await asked('correctness')).provider, fakeAdapter().provider);
  assert.ok(!('provider' in (await asked('test_run'))));
});
