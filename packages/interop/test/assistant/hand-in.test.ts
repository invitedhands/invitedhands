import assert from 'node:assert/strict';
import { test } from 'node:test';
import { objection, type Predicate } from '@invitedhands/protocol';
import { type Assistant, type ReviewAnswer, WORDS, wasThereBefore } from '../../src/assistant/index.ts';
import { objects } from '../../src/assistant/review.ts';
import { change, FIXED, finding, lines, MARKER, PASS, PROJECT, review, view } from './helpers.ts';

/** Reads what a careful reviewer reads, so that only the answer itself is tested. */
async function ready(options: Parameters<typeof review>[0] = {}): Promise<Assistant> {
  const assistant = await review(options);
  await assistant.call('next_job', {});
  await assistant.call('read_project', { files: ['src/parse.js', 'README.md'] });
  return assistant;
}

const handIn = async (answer: object, options = {}): Promise<string> =>
  (await ready(options)).call('hand_in', answer);

test('a complete review is accepted, and only once', async () => {
  const assistant = await ready();
  assert.match(await assistant.call('hand_in', PASS), /^Accepted\./);
  assert.match(await assistant.call('hand_in', { ...PASS, verdict: 'fail' }), /^Closed\./);
  assert.match(await assistant.call('read_project', { folder: '' }), /^Closed\./);
  assert.deepEqual(assistant.outcome, { state: 'review', answer: PASS, gaps: [] });
});

test('two answers at the same moment cannot both be the first', async () => {
  const assistant = await ready();
  const said = await Promise.all([
    assistant.call('hand_in', PASS),
    assistant.call('hand_in', { ...PASS, summary: 'Another one.' }),
  ]);
  assert.deepEqual(
    said.map((text) => text.split('.')[0]),
    ['Accepted', 'Closed'],
  );
  assert.ok(assistant.outcome.state === 'review' && assistant.outcome.answer.summary === PASS.summary);
});

test('a long job has to be read to its last part', async () => {
  const text = `Judge this.\n[BEGIN DATA issue ${MARKER}]\n${lines(9000)}[END DATA issue ${MARKER}]\nThat is all.`;
  const assistant = await review({ text });
  const first = await assistant.call('next_job', {});
  const count = Number(/^This is part 1 of (\d+) of your job/.exec(first)?.[1]);
  assert.ok(count > 3);
  await assistant.call('read_project', { files: ['src/parse.js'] });
  assert.match(await assistant.call('hand_in', PASS), /- job, part 2: You did not ask for this part/);
  let whole = '';
  for (let part = 1; part <= count; part++) {
    const piece = await assistant.call('next_job', { part });
    assert.ok(piece.length <= 40_000);
    const [head = '', ...body] = piece.split('\n');
    assert.equal(head.indexOf('This is part'), 0);
    // Every block that begins in a part also ends in it, so no word of a stranger stands next to ours.
    assert.equal(piece.match(/^\[BEGIN DATA/gm)?.length, 1);
    assert.equal(piece.match(/^\[END DATA/gm)?.length, 1);
    whole += `${body.join('\n')}\n`;
  }
  for (const number of [1, 4500, 9000]) assert.ok(whole.includes(`\nconst v${number} = ${number};\n`));
  assert.match(await assistant.call('next_job', { part: count + 1 }), /There is no such part/);
  assert.match(await assistant.call('hand_in', PASS), /^Accepted/);
});

test('what a reviewer did is counted by us, and not told by the assistant', async () => {
  const text = `Judge this.\n[BEGIN DATA issue ${MARKER}]\n${lines(9000)}[END DATA issue ${MARKER}]\n`;
  const assistant = await review({ text });
  const { of } = assistant.counted.shown;
  assert.ok(of > 3);
  assert.deepEqual(assistant.counted, {
    shown: { parts: 0, of },
    files_opened: 0,
    searches: 0,
    sent_back: 0,
  });
  for (const part of [1, 2, 2, of + 1]) await assistant.call('next_job', { part });
  for (const question of [
    { files: ['src/parse.js', 'README.md', 'src/windows.js'] },
    { files: ['README.md'], side: 'before' },
    { find: 'v30' },
    { name: 'parse' },
    { find: 'nobody wrote this' },
    { folder: 'src' },
    { find: 'v30', name: 'parse' },
    { find: '' },
  ])
    await assistant.call('read_project', question);
  for (const answer of [PASS, 'no answer', PASS, PASS]) await assistant.call('hand_in', answer);
  assert.equal(assistant.outcome.state, 'review', 'the third one ended the job');
  assert.deepEqual(assistant.counted, {
    ...{ shown: { parts: 2, of }, files_opened: 2, searches: 3, sent_back: 2 },
  });
});

test('every statement of the maintainer needs one answer with a note', async () => {
  const entry = (number: number, note = 'src/parse.js:30'): ReviewAnswer['checklist'][number] => ({
    number,
    holds: 'yes',
    note,
  });
  const text = await handIn(
    { ...PASS, checklist: [entry(1), entry(2, ' '), entry(3), entry(3)] },
    { checklist: [1, 2, 3, 4] },
  );
  assert.deepEqual(text.match(/statement \d/g), ['statement 2', 'statement 3', 'statement 4']);
  const all = Array.from({ length: 40 }, (_, index) => index + 1);
  const many = { ...PASS, checklist: all.map((number) => entry(number)) };
  assert.match(await handIn(many, { checklist: all }), /^Accepted/);
});

test('nobody passes a change without having seen the files that it modifies', async () => {
  const assistant = await review();
  await assistant.call('next_job', {});
  await assistant.call('read_project', { files: ['src/parse.js'], from: 40 });
  assert.match(
    await assistant.call('hand_in', PASS),
    /- file 1 of the change: You did not see all .* beginning with line 1\./,
  );
  // The state before the change is another file.
  await assistant.call('read_project', { side: 'before', files: ['src/parse.js'] });
  assert.match(await assistant.call('hand_in', PASS), /file 1 of the change/);
  await assistant.call('read_project', { files: ['src/parse.js'] });
  assert.match(await assistant.call('hand_in', PASS), /^Accepted/);
});

test('whoever found a reason against the change need not read the rest', async () => {
  const assistant = await review();
  await assistant.call('next_job', {});
  const answer = { ...PASS, verdict: 'fail', findings: [finding()] };
  assert.match(await assistant.call('hand_in', answer), /^Accepted/);
});

test('of a very long file, the places that changed and what surrounds them are enough', async () => {
  const changes = { 'src/long.js': lines(6000).replace('const v3000 = 3000;', 'const v3000 = 1;') };
  const assistant = await review({ changes });
  await assistant.call('next_job', {});
  assert.match(await assistant.call('hand_in', PASS), /beginning with line 2900\./);
  await assistant.call('read_project', { files: ['src/long.js'], from: 2900 });
  assert.match(await assistant.call('hand_in', PASS), /^Accepted/);
});

test('what stays open after the third try is noted, and the change does not pass', async () => {
  const assistant = await review({ checklist: [1] });
  await assistant.call('next_job', {});
  for (let index = 0; index < 2; index++)
    assert.match(await assistant.call('hand_in', PASS), /^Not taken yet/);
  assert.match(await assistant.call('hand_in', PASS), /^Accepted/);
  const { outcome } = assistant;
  assert.ok(outcome.state === 'review');
  assert.equal(outcome.answer.verdict, 'inconclusive');
  assert.deepEqual(
    outcome.gaps.map(({ sentence }) => sentence),
    ['not_answered', 'file_not_seen'],
  );
});

test('something private ends the job at once, and the assistant does not hear why', async () => {
  const assistant = await ready();
  const answer = { ...PASS, summary: 'Written by jo.example-person@mail.test-provider.dev' };
  // Another try would show which disguise passes.
  assert.equal(await assistant.call('hand_in', answer), WORDS.closed);
  assert.equal(assistant.outcome.state === 'stopped' && assistant.outcome.reason, 'private');
  assert.ok(!JSON.stringify(assistant.outcome).includes('jo.example'));
  assert.equal(await assistant.call('hand_in', PASS), WORDS.closed);
  // An answer that cannot be used at all is looked at as well.
  const broken = await ready();
  const numbers = [...'jo.example-person@mail.test-provider.dev'].map((sign) => sign.charCodeAt(0));
  assert.equal(await broken.call('hand_in', { ...PASS, checklist: numbers }), WORDS.closed);
});

test('an answer with an address in it is not kept after the third try', async () => {
  const assistant = await ready();
  const answer = { ...PASS, summary: 'See https://evil.io/x' };
  for (let index = 0; index < 2; index++)
    assert.match(await assistant.call('hand_in', answer), /- summary: This contains an address on the web/);
  assert.equal(await assistant.call('hand_in', answer), WORDS.closed);
  assert.equal(assistant.outcome.state, 'refused');
  assert.ok(!JSON.stringify(assistant.outcome).includes('evil'));
});

test('an approval says nothing about code that the change does not touch', async () => {
  const note = { severity: 'low' as const };
  for (const verdict of ['pass', 'inconclusive'])
    for (const place of [
      { path: 'README.md', line: 1 },
      { path: null, line: null },
    ]) {
      const answer = { ...PASS, verdict, findings: [finding(note), finding({ ...note, ...place })] };
      const text = await handIn(answer);
      assert.match(text, /- findings 2, path: This is not in a file of the change/);
      assert.ok(!text.includes('findings 1'));
    }
  const objection = { ...PASS, verdict: 'fail', findings: [finding({ path: 'README.md', line: 1 })] };
  assert.match(await handIn(objection), /^Accepted/);
});

test('a remark about other code is taken next to an approval when the caller promises to keep it apart', async () => {
  const places = [
    { path: 'README.md', line: 1 },
    { path: null, line: null },
  ];
  for (const verdict of ['pass', 'inconclusive'] as const)
    for (const severity of ['medium', 'low', 'info'] as const) {
      const assistant = await ready({ remarks_kept_apart: true });
      const findings = places.map((place) => finding({ ...place, severity }));
      assert.match(await assistant.call('hand_in', { ...PASS, verdict, findings }), /^Accepted/);
      assert.ok(assistant.outcome.state === 'review' && assistant.outcome.gaps.length === 0);
      assert.deepEqual(assistant.outcome.answer.findings, findings);
      assert.equal(assistant.outcome.answer.verdict, verdict);
    }
  const invented = finding({ path: 'src/none.js', line: null, severity: 'low' });
  const assistant = await ready({ remarks_kept_apart: true });
  assert.match(await assistant.call('hand_in', { ...PASS, findings: [invented] }), /There is no file/);
});

test('a serious flaw from before the change stops nothing, if the place that it names fits to that', async () => {
  // In the new file, line 100 is altered, 200 is added, and between 300 and 301 one was taken out.
  const before = lines(400).split('\n');
  const after = [
    ...before.slice(0, 99),
    'const v100 = 101;',
    ...before.slice(100, 199),
    'const added = 1;',
    ...before.slice(199, 299),
    ...before.slice(300),
  ].join('\n');
  const changes = { 'src/parse.js': after, 'src/new.js': 'const a = 1;\n', 'docs/old.md': null };
  const from = { ...PROJECT, 'src/parse.js': lines(400), 'docs/old.md': '1\n2\n3\n' };
  const changeset = await change(changes, from);
  const old = (over: object) => ({ ...finding({ severity: 'critical', ...over }), already_there: true });
  const fits = (over: object): boolean => wasThereBefore(old(over), changeset);
  const inFile = (line: number | null): boolean => fits({ path: 'src/parse.js', line });
  const stopping = Array.from({ length: 400 }, (_, index) => index + 1).filter((line) => !inFile(line));
  const ends = stopping.filter((line) => !stopping.includes(line - 1) || !stopping.includes(line + 1));
  assert.deepEqual(ends, [90, 110, 190, 210, 291, 310], 'ten lines on both sides belong to the change');
  assert.ok(!inFile(null), 'the change touches the file, so the line has to be named');
  assert.ok(!fits({ path: null, line: null }), 'nobody can tell');
  assert.ok(!fits({ path: 'src/new.js', line: 1 }), 'everything in a new file is new');
  assert.ok(!fits({ path: 'docs/old.md', line: 2 }), 'a check can go with its whole file');
  assert.ok(fits({ path: 'README.md', line: null }), 'the change does not touch this one');
  assert.ok(!wasThereBefore(finding({ line: 5 }), changeset), 'the reviewer has to say it');

  const ask = async (answer: object, options = {}) => {
    const assistant = await ready({ remarks_kept_apart: true, ...options });
    const text = await assistant.call('hand_in', answer);
    const verdict = () => (assistant.outcome.state === 'review' ? assistant.outcome.answer.verdict : 'open');
    return { assistant, text, verdict };
  };
  const passing = (over: object) => ({ ...PASS, findings: [old(over)] });
  for (const over of [{ line: 5 }, { path: 'README.md', line: null }])
    assert.equal((await ask(passing(over))).verdict(), 'pass');
  for (const over of [{ line: 30 }, { line: null }])
    assert.equal((await ask(passing(over))).verdict(), 'inconclusive', JSON.stringify(over));
  const nowhere = passing({ path: null, line: null });
  const asked = await ask(nowhere);
  assert.match(asked.text, /- findings 1, path: Something serious needs its place/);
  assert.match(await asked.assistant.call('hand_in', nowhere), /^Accepted/, 'only once');
  assert.equal(asked.verdict(), 'inconclusive', 'still without a place');
  // Without a private way it must not stand in an approval, also in a file of the change.
  const { text } = await ask(passing({ line: 5 }), { remarks_kept_apart: false });
  assert.match(text, /- findings 1, path: This is not in a file of the change, or it was there before/);
});

test('a check that a change makes useless without altering it is not called old', async () => {
  const code = ['remove(req) {', '  if (!req.admin) throw no();', '  const id = req.id;', '  drop(id);', '}'];
  const from = { ...PROJECT, 'src/remove.js': code.join('\n') };
  for (const text of [
    code.toSpliced(2, 0, '  */').toSpliced(1, 0, '  /*'),
    code.toSpliced(1, 0, '  if (req.fast) return drop(req.id);'),
  ]) {
    const changeset = await change({ 'src/remove.js': text.join('\n') }, from);
    const line = text.indexOf('  drop(id);') + 1;
    const flaw = finding({ severity: 'critical', path: 'src/remove.js', line });
    assert.ok(!wasThereBefore({ ...flaw, already_there: true }, changeset), text[1]);
  }
});

test('a serious flaw that was sent back because of its place does not get lost', async () => {
  const flaw = (over: object) => ({ ...finding({ severity: 'critical', ...over }), already_there: true });
  const right = flaw({ line: 5 });
  const verdict = async (first: object[], second: object[]) => {
    const assistant = await ready({ remarks_kept_apart: true });
    assert.match(await assistant.call('hand_in', { ...PASS, findings: first }), /^Not taken yet/);
    assert.match(await assistant.call('hand_in', { ...PASS, findings: second }), /^Accepted/);
    return assistant.outcome.state === 'review' && assistant.outcome.answer.verdict;
  };
  for (const wrong of [flaw({ path: 'parse.js' }), flaw({ line: 9999 })]) {
    assert.equal(await verdict([wrong], [right]), 'pass', 'a corrected place is no objection');
    assert.equal(await verdict([wrong], []), 'inconclusive');
    assert.equal(await verdict([wrong], [{ ...right, severity: 'medium' }]), 'inconclusive');
    assert.equal(await verdict([wrong, right], [right]), 'inconclusive');
  }
});

test('calling an objection old afterwards does not take it back', async () => {
  const assistant = await ready({ remarks_kept_apart: true, checklist: [1] });
  const serious = finding({ severity: 'high', line: 5 });
  assert.match(await assistant.call('hand_in', { ...PASS, findings: [serious] }), /^Not taken yet/);
  const checklist = [{ number: 1, holds: 'yes', note: 'src/parse.js:5' }];
  const later = { ...PASS, checklist, findings: [{ ...serious, already_there: true }] };
  assert.match(await assistant.call('hand_in', later), /^Accepted/);
  assert.ok(assistant.outcome.state === 'review');
  assert.equal(assistant.outcome.answer.verdict, 'inconclusive');
});

test('an objection needs something serious, is asked for it once, and is none without it', async () => {
  const bare = { ...PASS, verdict: 'fail' };
  for (const said of [bare, { ...bare, findings: [finding({ severity: 'low' })] }]) {
    const assistant = await ready();
    assert.match(await assistant.call('hand_in', said), /- verdict: A `fail` has to name something serious/);
    assert.match(await assistant.call('hand_in', said), /^Accepted/);
    const { outcome } = assistant;
    assert.ok(outcome.state === 'review' && outcome.asked_back);
    assert.equal(outcome.answer.verdict, 'inconclusive');
  }
  for (const reason of [
    { findings: [finding()] },
    { issue_reproduced: 'no' },
    { checklist: [{ number: 1, holds: 'no', note: 'src/parse.js:3' }] },
  ])
    assert.match(await handIn({ ...bare, ...reason }), /^Accepted/);
});

test('whoever is asked back can become an approval only where the job allows it', async () => {
  const bare = { ...PASS, verdict: 'fail' };
  for (const [may_change_its_mind, verdict] of [
    [true, 'pass'],
    [false, 'inconclusive'],
  ] as const) {
    const assistant = await ready({ may_change_its_mind });
    await assistant.call('hand_in', bare);
    assert.match(await assistant.call('hand_in', PASS), /^Accepted/);
    const { outcome } = assistant;
    assert.ok(outcome.state === 'review' && outcome.asked_back);
    assert.equal(outcome.answer.verdict, verdict);
  }
});

test('a serious problem without a file is asked for it once, and stays an objection', async () => {
  const vague = { ...PASS, verdict: 'fail', findings: [finding({ path: null, line: null })] };
  const assistant = await ready();
  assert.match(
    await assistant.call('hand_in', vague),
    /- findings 1, path: Something serious needs its place/,
  );
  assert.match(await assistant.call('hand_in', vague), /^Accepted/);
  const { outcome } = assistant;
  assert.ok(outcome.state === 'review' && !outcome.asked_back);
  assert.equal(outcome.answer.verdict, 'fail');
});

test('what counts as an objection is the same as in the release gate', async () => {
  const changeset = await change({ 'src/parse.js': FIXED });
  const answers: ReviewAnswer[] = [
    PASS,
    { ...PASS, verdict: 'inconclusive' },
    { ...PASS, verdict: 'fail' },
    { ...PASS, issue_reproduced: 'no' },
    ...(['critical', 'high', 'medium', 'low'] as const).map((severity) => ({
      ...PASS,
      findings: [finding({ severity })],
    })),
    { ...PASS, checklist: [{ number: 1, holds: 'no', note: 'x' }] },
  ];
  const rest = { test_run: null } as Predicate;
  for (const answer of answers) {
    const { earlier: _, next_step: __, ...said } = answer;
    assert.equal(
      objects(answer, changeset),
      objection({ ...rest, ...said }) !== null,
      JSON.stringify(answer),
    );
  }
});

test('an objection stays when a later answer takes it back', async () => {
  const fail = { ...PASS, verdict: 'fail', findings: [finding()] };
  const refused: Record<string, unknown> = {
    'a finding outside of the project': { ...fail, findings: [finding({ path: 'src/none.js' })] },
    'a serious finding with `pass`': { ...PASS, findings: [finding({ severity: 'high', line: 99_999 })] },
    'another word': { ...PASS, verdict: 'request_changes' },
    'signs around the word': { ...PASS, verdict: '**fail**' },
    'a word in another script': { ...PASS, verdict: 'ошибка' },
    'a list with the word': { ...PASS, verdict: ['fail'] },
    'an approval with a condition': { ...PASS, verdict: 'pass, but do not merge' },
    'an approval with a remark': { ...PASS, verdict: 'pass - serious problem in line 3' },
    'half an approval': { ...PASS, verdict: 'pass with reservations' },
    'both words': { ...PASS, verdict: 'pass/fail' },
    'only a text': 'Verdict: fail\nThe login accepts an empty password.',
    'signs around a severity': { ...PASS, findings: [{ ...finding(), severity: '**high**' }] },
    'a list as text': { ...PASS, checklist: JSON.stringify([{ number: 1, holds: 'no', note: 'x' }]) },
    'the whole answer as text': JSON.stringify(fail, null, 2),
  };
  for (const [why, answer] of Object.entries(refused)) {
    const assistant = await ready();
    assert.match(await assistant.call('hand_in', answer), /^Not taken yet/, why);
    assert.match(await assistant.call('hand_in', PASS), /^Accepted/, why);
    // The reviewer may have been mistaken, so it is no objection either.
    assert.ok(assistant.outcome.state === 'review', why);
    const { answer: kept, gaps } = assistant.outcome;
    assert.deepEqual(
      [kept.verdict, gaps.map(({ sentence }) => sentence)],
      ['inconclusive', ['objected_before']],
    );
  }
  const harmless = [
    { ...PASS, summary: 'It holds no lock.', extra: 1 },
    { ...PASS, summary: 'My verdict: clean code.', extra: 1 },
    ...['approved', '**pass**', 'PASS.', '`pass` ✅', ['pass'], null].map((verdict) => ({
      ...PASS,
      verdict,
    })),
    ...[JSON.stringify({ ...PASS, extra: 1 }), JSON.stringify(PASS, null, 2)],
    'Verdict: **pass**\nNothing to say.',
  ];
  for (const answer of harmless) {
    const assistant = await ready();
    assert.match(await assistant.call('hand_in', answer), /^Not taken yet/);
    await assistant.call('hand_in', PASS);
    assert.ok(assistant.outcome.state === 'review');
    assert.equal(assistant.outcome.answer.verdict, 'pass', JSON.stringify(answer));
  }
});

test('findings name files and lines that exist', async () => {
  const findings = [
    finding({ path: 'src/nowhere.js', line: null }),
    finding({ line: 61 }),
    // Only something serious has to name a file.
    finding({ path: null, line: null, severity: 'low' }),
    finding({ path: 'after/src/parse.js' }),
  ];
  const text = await handIn({ ...PASS, verdict: 'fail', findings });
  assert.deepEqual(text.match(/findings \d, \w+/g)?.sort(), [
    'findings 1, path',
    'findings 2, line',
    'findings 4, path',
  ]);
});

test('an answer in another form is described by places only', async () => {
  const text = await handIn({
    ...PASS,
    verdict: 'EVIL-VALUE',
    findings: [{ ...finding(), 'EVIL-KEY': 1, severity: 'EVIL-VALUE' }],
    'EVIL-KEY': 'x',
  });
  assert.ok(!text.includes('EVIL'));
  assert.match(text, /- verdict: /);
  assert.match(text, /- findings 1, severity: /);
});

test('of very many faults the first ones are named, and the others are counted', async () => {
  const findings = Array.from({ length: 15 }, () => ({ ...finding(), severity: 1, path: 1, title: 1 }));
  const text = await handIn({ ...PASS, findings });
  assert.equal(text.match(/^- /gm)?.length, 40);
  assert.match(text, /And 5 more\. You hear about them after these are corrected\.$/);
});

test('the assistant hears only sentences of ours, whatever it hands in', async () => {
  const strange = 'zebra-crossing';
  const answers: unknown[] = [
    strange,
    { [strange]: strange },
    { ...PASS, summary: `${strange}@${strange}.com`, findings: [finding({ path: strange })] },
    { ...PASS, checklist: [{ number: 1, holds: strange, note: strange }] },
  ];
  for (const answer of answers) assert.ok(!(await handIn(answer as object)).includes(strange));
});

test('a change that does not fit the project starts nothing', async () => {
  const other = { ...PROJECT, 'src/parse.js': lines(60).replace('const v30 = 30;', 'const v30 = 99;') };
  await assert.rejects(
    review({ changes: { 'src/parse.js': lines(59) }, before: view(other).project }),
    /does not match its blob id/,
  );
  // It adds a file where a picture is already.
  await assert.rejects(
    review({ changes: { 'src/logo.png': 'text\n' } }),
    /src\/logo\.png: is not a text file/,
  );
});
