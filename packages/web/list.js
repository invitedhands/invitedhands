(() => {
  /*
   * What waits for a maintainer, for whoever has not installed the program. It says the same as `invitedhands inbox`, and
   * a test compares the two. Strangers wrote most of what arrives here. So it only ever becomes text, a link is built
   * from a number and the name that the maintainer typed, and an answer that does not fit is not shown at all.
   */
  const words = globalThis.ListWords;
  const { parseRepository } = globalThis.PolicyWizard;
  const byId = (id) => document.getElementById(id);
  const NOBODY =
    'No noticeboard answers at this address. Try again later, or ask whoever gave you the address of this page.';
  const UNREADABLE = 'The board answered something that this page cannot read, so nothing of it is shown.';

  /** An error with a sentence for the person. */
  class Told extends Error {}

  // ------------------------------------------------------------ text of strangers
  const HIDDEN = /[\p{Cc}\p{Cs}\u2028\u2029\p{Default_Ignorable_Code_Point}]/gu;
  const reveal = (line) =>
    line
      .replaceAll('\t', '→   ')
      .replace(HIDDEN, (character) => `\\u{${character.codePointAt(0).toString(16)}}`);
  /** On one line, without what nobody can see. */
  function safe(text, max) {
    const flat = text.replace(/[\t\n]+/g, ' ').replace(HIDDEN, '');
    // By signs and not by their halves, so that nothing is cut in two.
    const signs = [...flat];
    return signs.length > max ? `${signs.slice(0, max - 3).join('')}...` : flat;
  }
  const safeNotes = (notes) => notes.map((note) => safe(note, 300)).filter(Boolean);

  function make(tag, text = '', name = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    element.className = name;
    return element;
  }
  const hint = (text) => make('p', text, 'hint');
  /** Text of a stranger, in a block with a line at its side. Our own commands stand in blocks without one. */
  function said(text, nameOf = () => '') {
    const block = make('pre', '', 'theirs');
    block.append(...text.map((line) => make('span', reveal(line), nameOf(line))));
    return block;
  }
  const lines = (text) => text.trimEnd().split('\n');

  // ------------------------------------------------------------ our own words
  const plural = (count, noun, many = `${noun}s`) => `${whole(count)} ${count === 1 ? noun : many}`;
  function whole(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('not a number');
    return value;
  }
  function ours(table, name) {
    if (typeof name !== 'string' || !Object.hasOwn(table, name)) throw new TypeError('not a word of ours');
    return table[name];
  }

  /** Null for whatever is no day. */
  function dayInWords(text) {
    const at = /^\d{4}-\d{2}-\d{2}$/.test(String(text)) ? Date.parse(text) : Number.NaN;
    if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== text) return null;
    const words = { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' };
    return new Date(at).toLocaleDateString('en-GB', words);
  }

  /** The board sends a code and never a text. */
  function sentence({ says, with: gaps = {} }) {
    if (typeof says !== 'string' || !Object.hasOwn(words.sentences, says)) return words.unknown;
    const text = words.sentences[says];
    const values = {
      number: Number.isSafeInteger(gaps.number) && gaps.number >= 0 ? String(gaps.number) : null,
      next: Object.hasOwn(words.next, String(gaps.next)) ? words.next[gaps.next] : null,
      day: dayInWords(gaps.day),
    };
    const wanted = Object.keys(values).filter((name) => text.includes(`{${name}}`));
    if (wanted.length !== Object.keys(gaps).length || wanted.some((name) => values[name] === null))
      return words.unknown;
    return text.replace(/\{(number|next|day)\}/g, (_, name) => values[name]);
  }

  function lasting(ms) {
    const minutes = Math.max(1, Math.ceil(ms / 60_000));
    if (minutes < 90) return plural(minutes, 'minute');
    const hours = Math.round(minutes / 60);
    return hours < 36 ? plural(hours, 'hour') : plural(Math.round(hours / 24), 'day');
  }
  function whenLooked({ again_at: again, looked_at: looked }, now) {
    const next =
      again === null ? '' : again - now <= 60_000 ? 'in a minute' : `in about ${lasting(again - now)}`;
    if (looked === null) return next && ` It is looked at again ${next}.`;
    return ` The board looked at it ${lasting(now - looked)} ago${next && `, and looks again ${next}`}.`;
  }

  // ------------------------------------------------------------ the list
  const GROUP = {
    ...{ verified: 'ready', no_objection: 'ready', objections: 'objections' },
    ...{ in_progress: 'checking', outdated: 'outdated' },
  };
  // ------------------------------------------------------------ what nobody has checked yet
  function day(at) {
    const date = new Date(whole(at));
    if (Number.isNaN(date.getTime())) throw new TypeError('not a time');
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  const isDue = ({ yours_from: from }, now) => from !== null && now >= whole(from);
  /** Only people do the security review whom the policy names for it. Volunteers run the tests first. */
  const waitsForNamed = ({ named, missing }) => named === true && !missing.includes('test_run');
  function whenYours(one, now) {
    const { since, yours_from: from } = one;
    if (isDue(one, now)) return `It has been open since ${day(since)}.`;
    const waits = `It has waited since ${day(since)}.`;
    if (waitsForNamed(one)) return waits;
    if (from === null) return `${waits} Your policy leaves this to volunteers, however long it takes.`;
    return `${waits} ${day(from) === day(now) ? 'Later today' : `From ${day(from)} on`}, your own AI can do it.`;
  }
  function missingText({ missing, named }) {
    const all = missing.map((check) =>
      check === 'security' && named === true
        ? `${words.missing.security} ${words.named}`
        : ours(words.missing, check),
    );
    const last = all.pop();
    return all.length === 0 ? last : `${all.join(', ')} and ${last}`;
  }
  const onlyTests = ({ missing, since }, now) =>
    now - since >= 2 * 24 * 60 * 60 * 1000 &&
    missing.includes('test_run') &&
    missing.every((check) => check === 'test_run' || check === 'final');
  const ofChecks = (one, now) => ({
    ...{ group: isDue(one, now) ? 'yours' : waitsForNamed(one) ? 'security_review' : 'people' },
    ...{ number: one.number, title: one.title },
    ...{ place: one.kind === 'issue' ? 'issues' : 'pull', says: [], notes: [] },
    text: [
      `${ours(words.started, one.kind)}. Still missing: ${missingText(one)}. ${whenYours(one, now)}`,
      ...(onlyTests(one, now) ? [words.only_tests] : []),
    ].join(' '),
  });
  /** Where only the final check is missing, nobody waits for volunteers. That has its own place. */
  const checksIn = ({ open_checks: all = [] }) =>
    all.filter(({ missing }) => missing.some((check) => check !== 'final'));

  // ------------------------------------------------------------ what reviewers sent back
  function pointsText({ points, safety }) {
    const real = points.filter(({ state }) => state !== 'was_none');
    const solved = real.filter(({ state }) => state === 'solved').length;
    return [
      ...(real.length > 0 ? [`Serious points: ${real.length}, solved: ${solved}.`] : []),
      ...(whole(safety.open) > 0
        ? [`Open objections about safety: ${safety.open}. Only this project can read them.`]
        : []),
      ...(whole(safety.solved) > 0 ? [`Solved ones about safety: ${safety.solved}.`] : []),
    ];
  }
  /** What was counted comes first, because nobody can have made it up. */
  function whatWentWrong({ counted, chosen }) {
    const facts = counted
      .slice(0, 2)
      .map(({ says, with: gaps }) =>
        ours(words.counted_text, says).replace(/\{(number|of)\}/g, (_, name) => String(whole(gaps[name]))),
      );
    return [
      ...(facts.length > 0 ? [`Counted: ${facts.join(' ')}`] : []),
      ...(chosen
        ? [
            `${whole(chosen.how_many)} of ${whole(chosen.of)} reviewers say: ${ours(words.reasons, chosen.reason)}.`,
          ]
        : []),
    ];
  }
  function ofWentBack(one) {
    const asks = one.state === 'asks_project';
    const over = one.state === 'put_aside';
    const open = safeNotes(
      one.points.filter(({ state }) => state === 'open' || state === 'not_solved').map(({ text }) => text),
    );
    const theirs = asks || over ? (one.test ? [safe(one.test.name, 200)] : []) : open;
    return {
      ...{
        group: asks ? 'asks_you' : over ? 'needs_you' : 'went_back',
        number: one.issue,
        title: one.title,
        place: 'issues',
      },
      ...{
        says: over ? [hint(words.said_by.board), make('p', sentence({ says: 'put_aside' }))] : [],
        notes: [],
        box: theirs.length > 0 ? [asks || over ? words.the_test : words.still_open, theirs] : null,
      },
      text: [
        `a change for this issue, now in version ${whole(one.versions)}, which ${ours(words.stage, one.state)}.`,
        ...(asks || over ? whatWentWrong(one) : [`This is review ${whole(one.review)}.`]),
        ...pointsText(one),
        ...(asks ? [words.no_answer] : []),
        ...(asks && one.put_aside_at !== null
          ? [`On ${day(one.put_aside_at)} it is put aside by itself, and nobody reminds you.`]
          : []),
      ].join(' '),
    };
  }

  const ofResult = ({ pull_request: number, title, kind, result, reason, notes, tests_run }) => ({
    ...{ group: ours(GROUP, result), number, title, place: 'pull' },
    text: `${ours(words.what, kind)}: ${ours(words.ended, result)}`,
    says:
      result === 'objections' && reason
        ? words.by_board.includes(reason)
          ? [hint(words.said_by.board), make('p', reason)]
          : [hint(words.said_by.volunteer), said([safe(reason, 300)])]
        : [],
    // About commits that nobody can merge any more, they would only mislead.
    notes:
      result === 'outdated'
        ? []
        : [...(tests_run === false ? ['No volunteer ran the tests.'] : []), ...safeNotes(notes)],
  });
  function ofRefused(one, now) {
    const { kind, number, title, reason, again_at: again } = one;
    const isFinal = reason.says === 'waits_for_final_check';
    const isUnderWay = words.under_way.includes(reason.says);
    return {
      group: isFinal ? 'final_check' : isUnderWay ? 'people' : again === null ? 'needs_you' : 'waiting',
      ...{ number, title, place: kind === 'issue' ? 'issues' : 'pull' },
      text: isFinal
        ? `${ours(words.done, kind)}, and everything else has passed`
        : isUnderWay
          ? `${ours(words.started, kind)}, which waits for somebody`
          : `${ours(words.asked, kind)}, and nobody can start on it.${whenLooked(one, now)}`,
      says: isFinal ? [] : [hint(words.said_by.board), make('p', sentence(reason))],
      notes: [],
    };
  }
  const ofPreview = ({ issue, title, notes }) => ({
    ...{ group: 'preview', number: issue, title, place: 'issues', says: [], notes: safeNotes(notes) },
    text: 'a finished change for this issue. Nothing was sent',
  });

  function summary(name, items) {
    const [ready, rest] = [true, false].map((wanted) =>
      words.counted
        .filter((group) => group.ready === wanted)
        .map((group) => ({ ...group, count: items.filter((item) => item.group === group.name).length }))
        .filter(({ count }) => count > 0)
        .map(({ count, one, many }) => plural(count, one, many)),
    );
    if (ready.length > 0) return `${[...ready, ...rest].join(', ')}.`;
    return rest.length > 0
      ? `Nothing is ready for you yet: ${rest.join(', ')}.`
      : `The board knows of nothing that waits for you in ${name}.`;
  }

  /** What stands above the lists: when nothing new starts, and a serious objection to large work. */
  const above = (name, { open_pull_requests: { now, limit }, about_goals: goals, more_open: many }) => [
    ...(whole(limit) > 0 && whole(now) >= limit
      ? [
          `${now} of at most ${limit} pull requests by volunteers ${now === 1 ? 'is' : 'are'} open. Nothing new starts until you merge or close one.`,
        ].map((text) => make('p', text))
      : []),
    ...(many === true ? [make('p', words.many_open)] : []),
    ...goals.flatMap(({ goal, part }) => [
      make(
        'p',
        `There is a serious objection to all parts of #${whole(goal)} together, by whoever read #${whole(part)} for security. Some of that code may be merged already, so only you can read it.`,
        'notice',
      ),
      make('p', 'To read it, type this in a terminal:'),
      make('pre', `invitedhands inbox ${name}`),
    ]),
  ];

  function below(name, group, items) {
    if (group === 'asks_you')
      return [
        make('p', words.answer),
        make('pre', items.map(({ number }) => `invitedhands answer ${name} ${whole(number)}`).join('\n')),
      ];
    if (group === 'went_back')
      return [make('p', words.step_in), make('pre', `invitedhands answer ${name} <issue>`)];
    if (group === 'ready' || group === 'objections')
      return [
        make('p', words.read_report),
        make('pre', `invitedhands check https://github.com/${name}/pull/${whole(items[0].number)}`),
      ];
    if (group === 'yours')
      return [
        make('p', words.finish),
        make('pre', items.map(({ number }) => `invitedhands finish ${name} ${whole(number)}`).join('\n')),
      ];
    if (group === 'preview')
      return [
        make(
          'p',
          'To get finished changes as pull requests from now on, answer "Yes, send it" on the setup page. What is finished already is not sent afterwards.',
        ),
      ];
    if (!Object.hasOwn(words.named_roles, group)) return [];
    const role = words.named_roles[group];
    return [make('p', words.named_check), make('pre', `invitedhands work --role ${role} --project ${name}`)];
  }

  function notListed({ refused, previews }) {
    const some = [
      ...(whole(refused) > 0 ? [`${refused} more that you asked for and nobody can start on`] : []),
      ...(whole(previews) > 0 ? [plural(previews, 'more finished preview')] : []),
    ];
    return some.length === 0
      ? []
      : [make('p', `And ${some.join(', and ')}. They come up once some of these are settled.`)];
  }

  // ------------------------------------------------------------ one preview in full
  function diffLines(files) {
    const out = [];
    const show = (mark, text) => {
      out.push(`${mark} ${text}`);
      if (text.length > 300) out.push(`\\ the line above has ${text.length} characters; read it to the end`);
    };
    for (const { path, op, hunks } of files) {
      out.push(`--- ${op === 'add' ? '/dev/null' : `a/${path}`}`);
      out.push(`+++ ${op === 'delete' ? '/dev/null' : `b/${path}`}`);
      let shift = 0;
      for (const { start, remove, add } of hunks) {
        const from = whole(start) + (remove.length ? 1 : 0);
        const to = start + shift + (add.length ? 1 : 0);
        out.push(`@@ -${from},${remove.length} +${to},${add.length} @@`);
        for (const text of remove) show('-', text);
        for (const text of add) show('+', text);
        shift += add.length - remove.length;
      }
    }
    return out;
  }

  function statement({ role, verdict, summary: text, findings }) {
    const found = findings.length === 0 ? 'no findings' : plural(findings.length, 'finding');
    const who = ours(words.who, role);
    return [
      make('p', role === 'implementer' ? who : `${who}: ${ours(words.verdict, verdict)}, ${found}`),
      said([
        ...lines(text),
        ...findings.flatMap(({ severity, summary: what, path, line }) =>
          lines(`${severity}: ${what}${path ? ` (${path}${line ? `, line ${line}` : ''})` : ''}`),
        ),
      ]),
    ];
  }

  function previewParts(name, { issue, title, changeset: { files }, statements, notes }) {
    const count = files.flatMap(({ hunks }) =>
      hunks.flatMap(({ add, remove }) => [...add, ...remove]),
    ).length;
    return [
      make(
        'p',
        `A preview: this is what volunteers would have offered you for issue #${issue} of ${name}. Nothing was sent, and nobody signed it. Its title:`,
      ),
      said(lines(title)),
      make('p', `The change: ${plural(files.length, 'file')}, ${plural(count, 'line')}.`),
      said(diffLines(files), (line) => (line.startsWith('+ ') ? 'changed' : '')),
      ...(notes.length > 0 ? [make('p', words.look), said(notes.flatMap(lines))] : []),
      ...statements.flatMap(statement),
    ];
  }

  // ------------------------------------------------------------ asking the board
  async function ask(path) {
    const answer = await fetch(path, {
      ...{ credentials: 'omit', cache: 'no-store', redirect: 'error' },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    const body = await answer?.json().catch(() => null);
    if (answer?.ok) return body;
    if (!body?.error?.says) throw new Told(NOBODY);
    throw new Told(body.error.says === 'project_not_listed' ? words.not_known_yet : sentence(body.error));
  }
  function press(text, act) {
    const button = make('button', text);
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      await act();
      button.disabled = false;
    });
    return button;
  }
  const why = (error) => (error instanceof Told ? error.message : UNREADABLE);

  /** One project, from the moment somebody asks for it. */
  class List {
    #name;
    #pages = [];
    /** What was opened stays open when more arrives. */
    #previews = new Map();
    constructor({ owner, name }) {
      this.#name = `${owner}/${name}`;
    }

    async #ask(rest) {
      const body = await ask(`/v1/repos/${this.#name}/${rest}`);
      const { owner, name } = body.repository;
      if (`${owner}/${name}`.toLowerCase() !== this.#name.toLowerCase())
        throw new TypeError('another project');
      return body;
    }

    async read(cursor = null) {
      byId('state').textContent = 'Reading the list …';
      const query = cursor === null ? '' : `?${new URLSearchParams({ cursor })}`;
      let text;
      try {
        const pages = [...this.#pages, await this.#ask(`results${query}`)];
        const { summed, parts } = this.#draw(pages);
        // Somebody asked for another project meanwhile.
        if (current !== this) return;
        this.#pages = pages;
        byId('list').replaceChildren(...parts);
        text = summed;
      } catch (error) {
        if (current !== this) return;
        text = why(error);
      }
      byId('state').textContent = text;
      // The button that was pressed is gone.
      if (cursor !== null) byId('state').focus();
    }

    #draw(pages) {
      const [first] = pages;
      const { next } = pages.at(-1);
      const now = Date.now();
      const checks = checksIn(first);
      const { went_back: back = [] } = first;
      const isBack = (number) => back.some(({ issue }) => issue === number);
      const due = checks.filter((one) => isDue(one, now));
      const waits = (place, number) =>
        checks.some((one) => one.number === number && (one.kind === 'issue' ? 'issues' : 'pull') === place) ||
        (place === 'issues' && isBack(number));
      const items = [
        ...first.previews.map(ofPreview),
        ...checks.filter((one) => due.includes(one) || !isBack(one.number)).map((one) => ofChecks(one, now)),
        ...back.filter(({ issue }) => !due.some(({ number }) => number === issue)).map(ofWentBack),
        ...first.refused
          .map((one) => ofRefused(one, now))
          .filter(({ group, place, number }) => group !== 'people' || !waits(place, number)),
        ...pages
          .flatMap(({ results }) => results.map(ofResult))
          .filter(({ group, place, number }) => group !== 'checking' || !waits(place, number)),
      ];
      const parts = [
        ...above(this.#name, first),
        ...words.groups.flatMap(({ name: group, title }) => {
          const some = items.filter((item) => item.group === group);
          if (some.length === 0) return [];
          const list = make('ul');
          list.append(...some.map((item) => this.#item(item)));
          const section = make('section', '', 'result');
          section.append(make('h2', title), list, ...below(this.#name, group, some));
          return [section];
        }),
        ...(typeof next === 'string'
          ? [
              make('p', 'There are more. These are the first ones.'),
              press('Show more', () => this.read(next)),
            ]
          : []),
        ...notListed(first.left_out),
        ...(items.length > 0 ? [hint(words.note)] : []),
      ];
      return { summed: summary(this.#name, items), parts };
    }

    #item({ group, number, title, place, text, says, notes, box = null }) {
      const link = make('a', `#${whole(number)}`);
      link.href = `https://github.com/${this.#name}/${place}/${number}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const item = make('li');
      const known = title && safe(title, 200);
      // Whoever hears the page instead of seeing it learns here that the next words are not ours.
      const and = known ? `${text.endsWith('.') ? '' : '.'} Its title:` : '';
      item.append(link, make('span', `, ${text}${and}`));
      if (known) item.append(said([known]));
      item.append(...says);
      if (notes.length > 0) item.append(hint(words.look), said(notes));
      if (box) item.append(hint(box[0]), said(box[1]));
      if (group === 'preview') item.append(this.#preview(number));
      return item;
    }

    #preview(issue) {
      const known = this.#previews.get(issue);
      if (known) return known;
      const place = make('div');
      const button = press('Show it', async () => {
        try {
          const body = await this.#ask(`previews/${issue}`);
          if (body.issue !== issue) throw new TypeError('another issue');
          place.replaceChildren(...previewParts(this.#name, body));
        } catch (error) {
          place.replaceChildren(button, make('p', why(error)));
        }
      });
      place.append(button);
      this.#previews.set(issue, place);
      return place;
    }
  }

  // ------------------------------------------------------------ the page
  let current = null;
  /** The address of the page names the project, so that somebody can keep it as a bookmark. */
  function show() {
    const project = parseRepository(location.hash.slice(1));
    current = project && new List(project);
    byId('list').replaceChildren();
    byId('state').textContent = '';
    byId('wrong').textContent = '';
    if (!project) return;
    byId('repository').value = `${project.owner}/${project.name}`;
    document.title = `${project.owner}/${project.name} - What waits for you`;
    current.read();
  }

  byId('ask').addEventListener('submit', (event) => {
    event.preventDefault();
    const project = parseRepository(byId('repository').value);
    if (!project) {
      byId('wrong').textContent = 'Write it as owner/name, or paste its address at GitHub.';
      return;
    }
    const hash = `#${project.owner}/${project.name}`;
    // A new address shows the list by itself. The same one again means: read it again.
    if (location.hash === hash) show();
    else location.hash = hash;
  });
  addEventListener('hashchange', show);
  byId('page').hidden = false;
  show();
})();
