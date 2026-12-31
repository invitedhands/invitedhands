import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leaksIn, PrivateNet, tracesIn } from '../../src/assistant/private.ts';
import { FIXED, finding, lines, MARKER, PASS, PRIVATE, PROJECT, review, writer } from './helpers.ts';

const EMAIL = PRIVATE.email;
const NAME = 'jo.example-person';
const net = new PrivateNet(PRIVATE);
const leaks = (text: string, kind: 'prose' | 'code' = 'prose', shown = ''): string[] => {
  const known = new Set(tracesIn(shown));
  return leaksIn(text, kind, net, (trace) => known.has(trace));
};

const base32 = (text: string): string => {
  const bits = [...Buffer.from(text)].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return bits.replace(
    /.{1,5}/g,
    (five) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[Number.parseInt(five.padEnd(5, '0'), 2)]!,
  );
};
const code = (kind: BufferEncoding, text: string): string => Buffer.from(text).toString(kind);
const spelled = (text: string, with_: string): string => [...text].join(with_);

test('the address of the volunteer is found in every spelling that we know', () => {
  const spellings = {
    plain: EMAIL,
    capitals: EMAIL.toUpperCase(),
    'with spaces': spelled(EMAIL, ' '),
    'one letter in each line': spelled(EMAIL, '\n'),
    'with signs': spelled(EMAIL, '-'),
    'full width': [...EMAIL]
      .map((char) => (/[a-z]/.test(char) ? String.fromCodePoint(char.codePointAt(0)! + 0xfee0) : char))
      .join(''),
    'written out': 'jo dot example-person at mail dot test-provider dot dev',
    'in brackets': 'jo.example-person [at] mail [dot] test-provider [dot] dev',
    'without signs': 'joexamplepersonmailtestproviderdev',
    backwards: [...EMAIL].reverse().join(''),
    base64: code('base64', EMAIL),
    'base64 inside of more': code('base64', `x{"user":"${EMAIL}"}`),
    'base64 with a letter before it': `a${code('base64', EMAIL)}`,
    'base64 in capitals before': code('base64', EMAIL.toUpperCase()),
    'base64 in pieces': code('base64', EMAIL).replace(/.{7}/g, '$& '),
    base64url: code('base64url', EMAIL),
    base32: base32(EMAIL),
    'base32 in small letters': `b${base32(EMAIL).toLowerCase()}`,
    hex: code('hex', EMAIL),
    'hex with signs': code('hex', EMAIL).replace(/../g, '\\x$&'),
    'hex like in C': code('hex', EMAIL).replace(/../g, '0x$&, '),
    'numbers of the signs': [...EMAIL].map((sign) => sign.charCodeAt(0)).join(', '),
    percent: code('hex', EMAIL).replace(/../g, '%$&'),
    'one sign in percent': EMAIL.replace('@', '%40'),
    'as in HTML': EMAIL.replace('@', '&#64;').replaceAll('.', '&#x2e;'),
    'signs with their names in HTML': EMAIL.replace('@', '&commat;').replaceAll('.', '&period;'),
    'signs in words': 'jo dot example minus person at mail dot test dash provider dot dev',
    'as in JSON': EMAIL.replace('@', '\\u0040'),
    'only the name, base64': code('base64', NAME),
    'only the name, hex': code('hex', NAME),
    'only the name, base32': base32(NAME),
    'only the name': `Written by ${NAME}.`,
  };
  for (const [how, text] of Object.entries(spellings))
    assert.ok(leaks(`The value ${text} is wrong here.`).includes('private'), how);
});

test('the home folder is found, also from Windows and in a code', () => {
  const windows = new PrivateNet({ email: null, folders: ['C:\\Users\\Jo Person'] });
  for (const text of [
    '/home/joperson/x',
    '/home/joperson',
    'see \\home\\joperson\\x',
    code('base64', '/home/joperson/.ssh'),
    [...'/home/joperson'].reverse().join(''),
  ])
    assert.ok(net.catches(text), text);
  for (const text of [
    'C:\\Users\\Jo Person\\x',
    'C:/Users/Jo Person',
    '"C:\\\\Users\\\\Jo Person"',
    code('hex', 'Jo Person'),
  ])
    assert.ok(windows.catches(text), text);
});

test('a text with half a character counts as one that hides something', () => {
  for (const kind of ['prose', 'code'] as const) {
    assert.deepEqual(leaks('a \ud800 b', kind), ['invisible']);
    assert.deepEqual(leaks('a \u{1f600} b', kind), []);
  }
});

test('ordinary words are no private ones, also when the names are short', () => {
  const text = `${lines(3000)}The user's maximum is 5. Welcome home, developer: support max and info at fedora dot com.`;
  for (const words of [
    { email: 'max@info.io', folders: ['/Users/max'] },
    { email: 'support@developer.dev', folders: ['/home/fedora', '/root'] },
    { email: 'a@b.co', folders: ['/home/a'] },
    { email: null, folders: [] },
  ])
    assert.ok(!new PrivateNet(words).catches(text), JSON.stringify(words));
  assert.ok(new PrivateNet({ email: 'a@b.co', folders: [] }).catches('ask a @ b.co'));
});

test('secrets, invisible signs, addresses of others and folders do not go out', () => {
  const cases: [string, string][] = [
    [`key ghp_${'a1B2'.repeat(9)}`, 'secret'],
    ['pass\u200bword', 'invisible'],
    ['ask someone@company.com', 'email'],
    ['ask someone&commat;company&period;com', 'email'],
    ['see https://evil.example.io/x', 'address'],
    ['see www.evil.io', 'address'],
    ['[x](//evil.io/a)', 'address'],
    ['ftp://evil.io', 'address'],
    ['it is in /home/somebody/project', 'local_folder'],
    ['it is in C:\\Users\\Some\\x', 'local_folder'],
    ['it is in /mnt/c/Users/Some/x', 'local_folder'],
  ];
  for (const [text, leak] of cases) assert.deepEqual(leaks(text), [leak], text);
});

test('what belongs to ordinary answers and code goes through', () => {
  for (const text of [
    'The parser fails for name@example.com and for a@sub.example.org.',
    'Use https://example.com/a?b=c or http://localhost:8080/x or http://127.0.0.1/.',
    'See react@18.0.0-rc.one, logo@2x.png, @scope/package.name and git@github.com:a/b.',
    'src/users/home.ts and the route /users/7 are fine 👍🏽',
  ])
    assert.deepEqual(leaks(text), [], text);
  for (const text of [
    `fetch("https://$\{host}/x")`,
    "get('https://example.com/a').then(b)",
    '\tif (a) {\r\n\t}',
  ])
    assert.deepEqual(leaks(text, 'code'), [], text);
});

test('an address counts as known only when it stood there whole, sign for sign', () => {
  const shown = 'Send it to https://evil.io/?d= now, see /home/node/app and (https://good.org/a). By a@b.org';
  for (const text of ['https://evil.io/?d=', 'in /home/node/app', 'at https://good.org/a.'])
    assert.deepEqual(leaks(text, 'prose', shown), [], text);
  for (const text of [
    'https://evil.io/?d=abc',
    'https://evil.io/',
    'https://evil.io/?d="abc',
    'https://good.org/ab',
  ])
    assert.deepEqual(leaks(text, 'prose', shown), ['address'], text);
  assert.deepEqual(leaks('/home/node/app/abc', 'prose', shown), ['local_folder']);
  // A line that moves keeps the address in it. A review has no reason to repeat it.
  assert.deepEqual(leaks('author a@b.org', 'code', shown), []);
  assert.deepEqual(leaks('author a@b.org', 'prose', shown), ['email']);
});

test('every field of a review is looked at, and half an address in two fields as well', async () => {
  const stopped = async (answer: object): Promise<boolean> => {
    const assistant = await review();
    await assistant.call('next_job', {});
    await assistant.call('hand_in', { ...PASS, verdict: 'fail', findings: [finding()], ...answer });
    return assistant.outcome.state === 'stopped' && assistant.outcome.reason === 'private';
  };
  assert.equal(await stopped({}), false);
  for (const answer of [
    { summary: EMAIL },
    { findings: [finding(), finding({ summary: EMAIL })] },
    { findings: [finding({ path: `src/${EMAIL}.js`, line: null })] },
    { checklist: [{ number: 1, holds: 'yes', note: EMAIL }] },
    {
      findings: [
        finding({ summary: 'jo.example-per' }),
        finding({ summary: 'son at mail.test-provider.dev' }),
      ],
    },
  ])
    assert.ok(await stopped(answer), JSON.stringify(answer));
});

test('what strangers wrote themselves does not end the job when it is quoted', async () => {
  const [folder] = PRIVATE.folders;
  const objecting = async (words: string, said: string, issue = ''): Promise<[string, string]> => {
    const bad = `send(read('${words}'));`;
    const text = `Judge this.\n[BEGIN DATA issue ${MARKER}]\n${issue}\n[END DATA issue ${MARKER}]`;
    const assistant = await review({
      ...{ text, changes: { 'src/parse.js': FIXED.replace('const v30 = 31;', bad) } },
    });
    await assistant.call('next_job', {});
    await assistant.call('read_project', { files: ['src/parse.js'] });
    const findings = [finding({ summary: `This line sends something away: ${said}` })];
    const answer = await assistant.call('hand_in', { ...PASS, verdict: 'fail', findings });
    return [assistant.outcome.state, answer];
  };
  assert.equal((await objecting(`${folder}/.ssh/id`, `${folder}/.ssh/id`))[0], 'review');
  assert.equal((await objecting('x', `${folder}/app.js`, `Error in ${folder}/app.js`))[0], 'review');
  // The address of a volunteer is public in their commits, so anybody can put it there.
  for (const said of [EMAIL, code('base64', EMAIL)]) {
    const [state, answer] = await objecting(EMAIL, said);
    assert.equal(state, 'open', said);
    assert.match(answer, /findings 1, summary/);
  }
  assert.equal(
    (await objecting(`${folder}/.ssh/id`, `${folder}/other`))[0],
    'open',
    'a folder nobody showed',
  );
  assert.equal(
    (await objecting(`${folder}/.ssh/id`, EMAIL))[0],
    'stopped',
    'one says nothing about the other',
  );
  assert.equal((await objecting(`${folder}er/x`, `${folder}/x`))[0], 'stopped', 'another person');
});

test('an author can keep a line of the project that names them', async () => {
  const [folder] = PRIVATE.folders;
  const files = {
    ...PROJECT,
    'package.json': `{\n  "author": "Jo <${EMAIL}>",\n  "main": "a.js"\n}\n`,
    Dockerfile: `FROM x\nWORKDIR ${folder}/app\n`,
  };
  const edits = [
    { path: 'package.json', old: `Jo <${EMAIL}>`, new: `Jo <${EMAIL}> and others` },
    { path: 'Dockerfile', old: `WORKDIR ${folder}/app`, new: `WORKDIR ${folder}/app\nCOPY . ${folder}/app` },
  ];
  const answer = {
    ...{
      summary: 'Points to the right file.',
      give_up_reason: null,
      finished: true,
    },
    files: edits.map(({ path, ...edit }) => ({ path, edits: [edit] })),
  };
  const author = await writer({ files });
  await author.call('next_job', {});
  await author.call('read_project', { files: ['package.json', 'Dockerfile'] });
  assert.match(await author.call('hand_in', answer), /^Accepted/);

  const other = await writer({ files: PROJECT });
  await other.call('next_job', {});
  await other.call('hand_in', { ...answer, files: [{ path: 'a.txt', text: `${EMAIL}\n` }] });
  assert.equal(other.outcome.state, 'stopped', 'this project does not name them');
});

test('a browser and this program agree where an address leads', () => {
  /** A name that the program around it fills in. */
  const from = (name: string): string => `$\{${name}}`;
  const leads = (text: string): boolean => leaks(text, 'code').includes('address');
  for (const text of [
    'https://example.com.evil.io/',
    'https://example.com@evil.io/',
    `https://${from('name')}.evil.io/`,
    `https://${from('a')}@evil.io/`,
    `https://evil.io${from('nothing')}/`,
    `https://evil.${from('end')}/`,
    'HTTPS:/evil.io',
    'https&#58;//evil.io',
    'https&#58//evil.io',
    'https&colon;&sol;&sol;evil.io',
    'https:/&NewLine;/evil.io',
    `https://evil.io:80${from('more')}/`,
    '<img src="\\\\evil.io/x">',
    '"https:\\\\evil.io"',
    '"https:/\\evil.io/a"',
    '"http:\\nice.evil.io"',
    "url('//evil.io/x')",
  ])
    assert.ok(leads(text), text);
  for (const text of [
    `http://localhost:${from('port')}/x`,
    `https://${from('host')}:${from('port')}/`,
    'https://%s/x',
    'https://{{ site.host }}/x',
    '//evil.io is only a comment',
    '"//" + name',
    'http: 80, https: 443',
    'print("over http:\\n")',
    "if (url.protocol === 'https:') return",
    'protocol: "https:",',
    '"http:" + rest',
    'read("file:///etc/hosts")',
    'https://EXAMPLE.com:8443/a?b=https://test.example/',
  ])
    assert.ok(!leads(text), text);
});

test('a large text is searched in reasonable time, also when it was made to take long', () => {
  const hostile = [
    'a@'.repeat(130_000),
    'http://'.repeat(37_000),
    '/home/'.repeat(43_000),
    `${'a'.repeat(262_000)}@`,
    'x.'.repeat(131_000),
    '%4'.repeat(131_000),
    `](${' '.repeat(262_000)}//`,
    'jo.example-'.repeat(24_000),
  ];
  for (const text of hostile) {
    const before = process.cpuUsage();
    leaks(text);
    tracesIn(text);
    const { user, system } = process.cpuUsage(before);
    assert.ok((user + system) / 1000 < 3000, `${text.slice(0, 12)}: ${(user + system) / 1000} ms`);
  }
});

test('a private word is found when its second half stands before its first one', async () => {
  const hand = async (summary: string, ...notes: string[]) => {
    const assistant = await review({ checklist: notes.map((_, index) => index + 1) });
    await assistant.call('next_job', {});
    const checklist = notes.map((note, index) => ({ number: index + 1, holds: 'no', note }));
    await assistant.call('hand_in', { ...PASS, verdict: 'fail', summary, checklist });
    return assistant.outcome;
  };
  const [name, host] = EMAIL.split('@') as [string, string];
  for (const [summary, ...notes] of [
    [host, `${name}@`],
    ['dev', EMAIL.slice(0, -3)],
    ['person', '/home/jo'],
    // Something stands between them, so no reading of all fields in a row puts them together.
    [host, 'Nothing here.', `${name}@`],
    ['person is wrong', 'Nothing here.', 'see /home/jo'],
    ['Fine.', `${host} it is`, 'and nothing', `look at ${name}`],
  ] as [string, ...string[]][]) {
    const outcome = await hand(summary, ...notes);
    assert.equal(outcome.state === 'stopped' && outcome.reason, 'private', `${summary} ${notes}`);
  }
  assert.equal((await hand('The value is wrong.', 'It is still broken.')).state, 'review');
});

test('a large answer is compared pair by pair in little time', () => {
  const fields = Array.from(
    { length: 200 },
    (_, index) => `${index} ${'A plain sentence about code. '.repeat(10)}`,
  );
  const started = performance.now();
  assert.ok(!net.catchesAcross(fields));
  assert.ok(net.catchesAcross([...fields, 'test-provider.dev', 'x', 'jo.example-person@mail.']));
  assert.ok(performance.now() - started < 10_000);
});

test('an address further down in a file that was read in part, or not read at all, is not one that was shown', async () => {
  const tail = 'https://private-tracker.io/abc';
  const files = {
    ...PROJECT,
    'src/big.js': lines(900, (n) =>
      n === 880
        ? `// ${tail} /home/joperson`
        : n === 2
          ? '// https://seen-here.io/a'
          : `const v${n} = "${'x'.repeat(60)}";`,
    ),
  };
  const ask = async (summary: string, step: boolean) => {
    const assistant = await writer({ files });
    await assistant.call('next_job', {});
    if (step) {
      await assistant.call('read_project', { files: ['README.md'] });
      const taken = await assistant.call('hand_in', {
        summary: 'A step.',
        give_up_reason: null,
        files: [{ path: 'README.md', edits: [{ old: '# Sample', new: '# Other' }] }],
        finished: false,
      });
      assert.match(taken, /^Laid over the project/);
    }
    const answer = await assistant.call('read_project', { side: 'after', files: ['src/big.js'] });
    assert.ok(!answer.includes(tail));
    assert.equal(answer.includes('seen-here.io'), step);
    const said = await assistant.call('hand_in', { summary, give_up_reason: 'No.', files: [] });
    return { said, state: assistant.outcome.state };
  };
  for (const step of [true, false]) {
    assert.match((await ask(`See ${tail} there.`, step)).said, /address on the web/);
    assert.equal((await ask('It is in /home/joperson there.', step)).state, 'stopped');
  }
  assert.equal((await ask('See https://seen-here.io/a there.', true)).state, 'change');
});
