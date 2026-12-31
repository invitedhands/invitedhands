import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { PRODUCT } from '@invitedhands/protocol';
import { practiceServer } from '../demo/practice-assistant.ts';
import { practiceCommands } from '../demo/practice-commands.ts';
import { PracticePage } from '../demo/practice-page.ts';
import { Village } from '../demo/village.ts';
import { Browser, plain, send } from '../packages/companion/test/cli/browser.ts';
import { openList } from '../packages/companion/test/cli/web-page.ts';

/** Somebody goes through the practice world in each of its three ways. No browser, no model and no network is used. */

async function practice(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'practice-test-'));
  const village = await Village.create(folder);
  const page = await PracticePage.open(village);
  t.after(async () => {
    await page.close();
    await village.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const base = `${page.link}/`;
  const { origin } = new URL(base);
  /** The start page, once nothing goes on any more. */
  const start = async (): Promise<string> => {
    for (;;) {
      const { text } = await send(base);
      if (!text.includes('http-equiv="refresh"')) return plain(text);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  return {
    ...{ village, page, base, origin, start },
    press: async (button: string): Promise<string> => {
      const { status } = await send(base + button, { method: 'POST', headers: { origin } });
      assert.equal(status, 303, button);
      return start();
    },
    open: async (): Promise<Browser> => Browser.open((await send(`${base}maintainer`)).headers.location!),
  };
}

type Typed = string | ((shown: string) => string);

/** Somebody at a keyboard, who answers one question after the other and can read what stands above. */
async function typing(village: Village, answers: [question: RegExp, answer: Typed][]): Promise<string> {
  const [keys, screen] = [new PassThrough(), new PassThrough()];
  let [text, seen] = ['', 0];
  const over = practiceCommands(village, keys, screen);
  screen.on('data', (chunk) => {
    text += String(chunk);
    const [next] = answers;
    if (!next?.[0].test(text.slice(seen))) return;
    answers.shift();
    seen = text.length;
    const answer = typeof next[1] === 'string' ? next[1] : next[1](text);
    setImmediate(() => keys.write(`${answer}\n`));
  });
  await over;
  assert.deepEqual(answers, []);
  return text;
}

test('a volunteer types commands: the questions, one job, and then the others go on', async (t) => {
  const { village } = await practice(t);
  const ready = /practice> $/;
  const { bin } = PRODUCT;
  const text = await typing(village, [
    [ready, 'dance'],
    [ready, `${bin} setup`],
    [/help open source\?[\s\S]*: $/, '1'],
    [/Your GitHub name[\s\S]*: $/, 'some-name'],
    [ready, `${bin} work`],
    [/Do this job now\?.*\s$/, 'yes'],
    [/Yes, send it[\s\S]*\s$/, '1'],
    [ready, 'others'],
    [ready, 'week'],
    [ready, `${bin} watch`],
    [ready, 'thief'],
    [ready, `${bin} watch`],
    [ready, 'end'],
  ]);
  assert.match(text, /This is not known here/);
  assert.match(text, /connected to .* as some-name[\s\S]*It is a simulation: nothing done here can reach/);
  assert.match(text, /Verdict: found a problem/, 'the first version of ada is wrong on purpose');
  assert.match(text, /The change for issue #13 of slug-kit is ready/);
  assert.match(text, /7 days passed/);
  const [before = '', after = ''] = text.split(/Somebody took over the npm account/);
  assert.match(before, /slug-kit: watched, nothing unusual/, 'whoever helped a project watches it');
  assert.match(after, /`slug-kit` `1\.0\.6` looks unusual[\s\S]*Wait a few days with this version/);
  assert.doesNotMatch(after, /Was this you/, 'only a maintainer can know that');
});

test('the settings for an assistant start the practice world', () => {
  const { mcpServers } = JSON.parse(readFileSync('demo/practice.json', 'utf8'));
  const [file, way] = mcpServers.practice.args;
  assert.ok(existsSync(file) && readFileSync(file, 'utf8').includes(`=== '${way}'`));
  assert.ok(readFileSync('README.md', 'utf8').includes('--mcp-config demo/practice.json'));
});

test('a volunteer talks to an assistant, and only the answers in its window count', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'practice-test-'));
  const village = await Village.create(folder);
  const [input, output] = [new PassThrough(), new PassThrough()];
  const over = practiceServer(village, input, output);
  t.after(async () => {
    input.end();
    await over.finally(() => village.close());
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const asked: string[] = [];
  /** What a person types and picks who wants to help and tests nothing. */
  const typed = { login: 'some-name', review: true };
  const PICK = /recommended|^Simulated|^One, at most|^One job now|^Yes/;
  const waiting = new Map<number, (result: Record<string, unknown>) => void>();
  const send = (message: object): unknown =>
    input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.method === 'elicitation/create') {
      asked.push(message.params.message);
      const { answer } = message.params.requestedSchema.properties;
      const picked = answer?.oneOf.find(({ title }: { title: string }) => PICK.test(title)).const;
      send({ id: message.id, result: { action: 'accept', content: answer ? { answer: picked } : typed } });
    } else waiting.get(message.id)?.(message.result ?? message.error);
  });
  const ask = (method: string, params: object): Promise<Record<string, unknown>> =>
    Promise.race([
      new Promise<Record<string, unknown>>((resolve) => {
        const id = waiting.size + 1;
        waiting.set(id, resolve);
        send({ id, method, params });
      }),
      over.then(() => assert.fail('the practice ended')),
    ]);
  const use = async (name: string, args: object = {}): Promise<string> =>
    JSON.stringify((await ask('tools/call', { name, arguments: args })).structuredContent);

  input.write('null\nnot a message\n');
  const capabilities = { elicitation: {} };
  const { instructions } = await ask('initialize', { protocolVersion: '2025-11-25', capabilities });
  assert.match(String(instructions), /^This is the practice world of .*Lets the person help/);
  const { tools } = (await ask('tools/list', {})) as { tools: { name: string }[] };
  const names = tools.map(({ name }) => name);
  assert.ok(names.includes('next_session') && names.includes('practice_others_work'), String(names));

  assert.match(await use('set_up_helping'), /"ready":true.*connected to .* as some-name/);
  asked.length = 0;
  assert.match(
    await use('offer_contribution', { repository: village.world.repository }),
    /its result was sent/,
  );
  assert.equal(asked.length, 3, 'the project, the job and the result');
  assert.match(await use('practice_others_work'), /The change for issue #13 of slug-kit is ready/);
  const [offer] = village.offers;
  assert.match(await use('practice_finished_changes'), /Say in the README what an empty title gives/);
  assert.match(await use('practice_finished_changes', { number: offer!.number }), /Verification code/);
  assert.match(
    await use('practice_cheat', { number: offer!.number }),
    /"check_before":"Genuine[^"]*","check_after":"Altered/,
  );
  assert.match(await use('practice_let_time_pass', { days: 7 }), /7 days passed/);
  assert.ok(names.includes('show_warnings'));
  assert.match(await use('practice_stolen_account'), /took over the npm account of mira-maintainer/);
  assert.match(await use('practice_let_time_pass', { days: 0 }), /"problem"/);
});

test('a maintainer makes a policy, asks for work and checks what comes back', async (t) => {
  const { village, open, press, base } = await practice(t);
  assert.match(await press('approve'), /The label comes after the policy/);
  assert.match(await press('publish'), /There is no policy yet/);

  const mira = await open();
  await mira.get(`${mira.base}my-project`);
  await mira.press(/^Continue\. I decide the rest myself$/, {
    'want-work': 'yes',
    submission: 'verified_only',
  });
  await mira.press(/^Save to my project$/);
  assert.match(mira.text, /You set this up once/);
  assert.match(await press('publish'), /put the policy of seed-diary on GitHub/);
  assert.match(await press('approve'), /put the label "ai-contribution-welcome" on issue #3/);
  assert.match(await press('final'), /Nothing waits for a final check by mira-maintainer/);
  assert.doesNotMatch(await press('others'), /The change for issue #3 of seed-diary is ready/);
  assert.match(
    await press('final'),
    /The change for issue #3 of seed-diary is ready.*The AI of mira-maintainer made the final check of the change for issue #3/,
  );

  const offer = village.offers.find(({ project }) => project === village.diaryName)!;
  const shown = plain((await send(`${base}change-${offer.number}`)).text);
  assert.match(shown, /Verification code/);
  const check = async (): Promise<string> => {
    await mira.get(`${mira.base}check`);
    await mira.press(/^Check/, { link: offer.link! });
    return mira.text;
  };
  assert.match(await check(), /Check a pull request Genuine/);
  await press(`tamper-${offer.number}`);
  assert.match(await check(), /Check a pull request Altered/);
});

test('a maintainer who wants only one waiting pull request checked reads what is wrong with it', async (t) => {
  const { village, open, press, base } = await practice(t);
  assert.match(plain((await send(`${base}waiting`)).text), /\+ const start = Date\.parse\(sown\);/);
  assert.match(await press('ask'), /The label comes after the policy/);

  const mira = await open();
  await mira.get(`${mira.base}my-project`);
  await mira.press('Only have waiting pull requests checked');
  await mira.press(/^Save to my project$/);
  await press('publish');
  assert.match(await press('approve'), /does not ask for this yet/, 'nothing else was switched on');
  assert.match(await press('ask'), /put the label "ai-check-welcome" on pull request #7 of seed-diary/);
  assert.match(await press('ask'), /There is such a label on pull request #7 already/);
  assert.match(await press('others'), /read pull request #7 of seed-diary for mistakes: found a problem/);
  const repository = `${village.world.maintainer}/${village.diaryName}`;
  const { text } = await village.maintainer.run('inbox', repository);
  assert.match(text, /The report says why:\s+#7, [\s\S]*in the time zone of the computer/);
  await mira.get(`${mira.base}inbox`);
  assert.match(mira.text, /1 report with objections is there\./);
  await mira.press('Read the report');
  assert.match(mira.text, /Check a pull request Objections\..*in the time zone of the computer/);
});

test('whoever takes every recommended answer reads previews, and nothing is offered', async (t) => {
  const { village, open, press, start, base, origin } = await practice(t);
  const mira = await open();
  await mira.get(`${mira.base}my-project`);
  await mira.press(/^Continue\. I decide the rest myself$/, { 'want-work': 'yes' });
  await mira.press(/^Save to my project$/);
  await press('publish');
  await press('approve');

  const button = { method: 'POST', headers: { origin } };
  await send(`${base}others`, button);
  await send(`${base}week`, button);
  await start();
  assert.ok(!village.story.includes('7 days passed.'), 'one press at a time');
  const [preview, ...more] = village.offers.filter(({ project }) => project === village.diaryName);
  assert.equal(preview?.link, null);
  assert.match(await start(), /Only a preview, as the policy of seed-diary says/);
  assert.equal((await send(`${base}change-${preview.number}`)).status, 404, 'GitHub shows nothing');
  const list = new URL((await send(`${base}list`)).headers.location!);
  assert.match((await send(list.href)).text, /What volunteers finished for your project/);
  const page = await openList(async (path) => {
    const { status, text } = await send(list.origin + path);
    return new Response(text, { status });
  }, list.hash);
  assert.equal(page.state(), '1 preview is finished.');
  await page.press('Show it');
  assert.match(page.list.textContent, /what volunteers would have offered you for issue #3/);
  await mira.get(`${mira.base}inbox`);
  assert.match(mira.text, /1 preview is finished/);

  const { length } = village.offers;
  assert.match(await press('others'), /there was nothing for them to do/);
  assert.deepEqual([more, village.offers.length], [[], length], 'each change is there once');
});

test('a volunteer who writes finds an issue as well, and nothing here leaves the computer', async (t) => {
  const { village } = await practice(t);
  const { world, you } = village;
  await you.join(world, 5);
  const { text } = await you.run('work', '--role', 'implementer');
  assert.match(text, /Issue: #12 [\s\S]*^Sent/m);
  assert.match((await you.run('history', '--log', '1')).text, /== sandbox/);
  await village.othersWork();
  assert.match(village.story.join(' '), /it was offered to the maintainer for you\. For real you do that/);
  const offered = village.offers.map(({ issue, link, pull }) => [issue, link !== null, pull.author]);
  assert.deepEqual(offered.sort(), [
    [12, true, 'you'],
    [13, true, 'ada-example'],
  ]);
  for (const other of ['https://github.com/', 'https://registry.example/', 'http://127.0.0.1:1/'])
    await assert.rejects(world.fetch(other), /must not contact/);
});

test('the command deletes its own folder, and what a practice left that was cut off', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'practice-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
  const start = (...args: string[]) => {
    const child = spawn(process.execPath, ['demo/practice.ts', ...args], {
      env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let [text, link] = ['', ''];
    let page: ReturnType<typeof send> | null = null;
    for (const part of [child.stdout, child.stderr])
      part.setEncoding('utf8').on('data', (chunk: string) => {
        text += chunk;
        if (link) return;
        link = /http:\/\/127\S+(?=\s)/.exec(text)?.[0] ?? '';
        if (link) page = send(`${link}/end`, { method: 'POST', headers: { origin: new URL(link).origin } });
      });
    return new Promise<[number | null, string, string]>((resolve, reject) =>
      child.on('close', (code) => {
        Promise.resolve(page).then((last) => resolve([code, text, last?.text ?? '']), reject);
      }),
    );
  };
  const over = spawn(process.execPath, ['--version'], { stdio: 'ignore' });
  await new Promise((resolve) => over.on('close', resolve));
  const name = (what: unknown): string => `${PRODUCT.slug}-practice-${what}`;
  const others = [name('notes'), name(`${process.pid}-running`), 'something-else'];
  for (const folder of [...others, name(`${over.pid}-left`)]) mkdirSync(join(tmp, folder));

  const [[wrong, says], [code, text, last]] = await Promise.all([start('comands'), start('--no-browser')]);
  assert.equal(wrong, 2);
  assert.match(says, /npm run practice -- commands/);
  assert.equal(code, 0, text);
  assert.match(text, /its folder is deleted/);
  assert.match(plain(last), /Practice is over/, 'the last page arrives before the connection ends');
  assert.deepEqual(readdirSync(tmp).sort(), others.sort());
});

test('a thief publishes in the name of a maintainer, who hears of it and reads what to do', async (t) => {
  const { village, open, press } = await practice(t);
  const mira = await open();
  /** The page looks by itself, and loads again until it is through. */
  const looked = async (): Promise<string> => {
    for (;;) {
      await mira.get(`${mira.base}watch`);
      if (!mira.html.includes('http-equiv="refresh"')) return mira.text;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  assert.match(await looked(), /mira-maintainer\/slug-kit Nothing unusual in the last seven days/);
  assert.match(await press('steal'), /published slug-kit 1\.0\.6\. At GitHub nobody sees anything/);
  const warned = await looked();
  assert.match(warned, /slug-kit 1\.0\.6 looks unusual/);
  assert.match(warned, /It brings tidy-string-helper , which was first published 5 hours before/);
  assert.match(warned, /It was published by hand/);
  await mira.get(`${mira.base}inbox`);
  assert.match(mira.text, /1\.0\.6 looks unusual\. Read it, and say whether it was you/);
  await mira.get(`${mira.base}watch`);
  await mira.press(/^No$/);
  assert.match(mira.text, /Somebody else has my account.*1\. /);
  await press('steal');
  assert.match(village.story.at(-1)!, /slug-kit 1\.0\.7/);
});

test('the start page answers only at its own address, and its buttons only to itself', async (t) => {
  const { page, base, village } = await practice(t);
  const { origin } = new URL(base);
  assert.equal((await send(`${origin}/`)).status, 404);
  assert.equal((await send(base, { headers: { host: 'evil.example' } })).status, 404);
  const told = village.story.length;
  for (const from of ['https://evil.example', undefined]) {
    const headers: Record<string, string> = from ? { origin: from } : {};
    assert.equal((await send(`${base}day`, { method: 'POST', headers })).status, 403);
  }
  assert.equal(village.story.length, told);
  assert.equal((await send(`${base}end`, { method: 'POST', headers: { origin } })).status, 200);
  await page.ended;
});
