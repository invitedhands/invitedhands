/**
 * Turns a maintainer's answers into the policy file and into plain sentences. No page, no network, no storage.
 *
 * This is a classic script, not a module, because browsers refuse modules on a page opened from disk. The command
 * `policy init` has the same logic in TypeScript. A test compares both, so neither can drift away from the other.
 */
(() => {
  const POLICY_PATH = '.github/ai-contributions.yml';
  const LIMITS = { files: 20, lines: 1000, perMonth: 20, share: 25, approvers: 20, paths: 100, days: 13 };

  const CHECK_LABEL = 'ai-check-welcome';
  const PLAN_LABEL = 'ai-plan-welcome';
  /** How much may reach a maintainer. The same sizes as in the program. */
  const SIZES = {
    one: { open: 1, week: 1, at_once: 1, checks_a_week: 10 },
    few: { open: 3, week: 5, at_once: 3, checks_a_week: 25 },
    lot: { open: 10, week: 25, at_once: 10, checks_a_week: 100 },
  };

  const DEFAULTS = {
    // Nothing is chosen for anybody: work, checks, plans, watch, cra.
    wants: [],
    types: ['documentation'],
    amount: 'one',
    tested_by: 'volunteer',
    profile: 'docs-only',
    submission: 'preview',
    label: 'ai-contribution-welcome',
    approvers: [],
    max_files: 5,
    max_diff_lines: 200,
    protected_paths: [],
    sign_off: 'none',
    // How long the checks wait for volunteers: a number, or 'never'.
    own_checks_after_days: 7,
    // GitHub names of the people whose AI does these two checks. Nobody means any volunteer.
    security: [],
    last_look: [],
    pull_requests: 'labelled',
    message: null,
    suggested_share_percent: null,
    condition: null,
  };

  // JSON strings are valid YAML strings, so quoting everything a person typed leaves nothing to interpret.
  const quote = (text) => JSON.stringify(text);
  const list = (items) => `[${items.map(quote).join(', ')}]`;

  function invitationText({ message, suggested_share_percent: share, condition }) {
    if (!message && share === null && !condition) return [];
    return [
      'invitation:',
      ...(message ? [`  message: ${quote(message)}`] : []),
      ...(share === null
        ? []
        : ['  # A suggestion. People choose for themselves.', `  suggested_share_percent: ${share}`]),
      ...(condition
        ? [
            '  # Our licence makes contributing a condition of use. This file only announces it; the licence decides.',
            '  mode: license_condition',
            '  condition:',
            `    terms: ${quote(condition.terms)}`,
            `    contributions_per_month: ${condition.contributions_per_month}`,
            `    applies_to: ${quote(condition.applies_to)}`,
            ...(condition.alternative_url
              ? [`    alternative_url: ${quote(condition.alternative_url)}`]
              : []),
          ]
        : []),
      '',
    ];
  }

  const wanted = ({ wants }, ...features) => features.some((feature) => wants.includes(feature));

  function checksText(answers) {
    if (!wanted(answers, 'checks')) return [];
    const { pull_requests: which, amount } = answers;
    const { at_once, checks_a_week } = SIZES[amount];
    return [
      'checks:',
      '  # Putting this label on a pull request asks volunteers to check it once, whoever wrote it.',
      '  # Without this section, volunteers do not check pull requests.',
      `  eligible_labels: ${list([CHECK_LABEL])}`,
      ...(which === 'labelled'
        ? []
        : [
            '  # outside: also every new one by people who are not members, without a label.',
            `  pull_requests: ${which}`,
            `  max_per_week: ${checks_a_week}`,
          ]),
      ...(at_once > 1 ? [`  max_active: ${at_once}`] : []),
      '',
    ];
  }

  const approversText = ({ approvers }) => [
    approvers.length > 0
      ? '  # Only labels applied by these accounts count.'
      : '  # Labels applied by any person who can label issues count. Bots and issue templates never do.',
    `  approvers: ${list(approvers)}`,
  ];

  /** Everything that is only about work on issues, except the tests. */
  function workText(answers) {
    const size = SIZES[answers.amount];
    return [
      'tasks:',
      '  # Putting this label on an issue approves that one issue. Nothing else is touched.',
      `  eligible_labels: ${list([answers.label])}`,
      ...approversText(answers),
      `  types: [${answers.types.join(', ')}]`,
      `  max_active: ${size.at_once}`,
      '',
      'changes:',
      `  max_files: ${answers.max_files}`,
      `  max_diff_lines: ${answers.max_diff_lines}`,
      '  # Always protected, also without a line here: workflows, dependencies, build files, licences.',
      `  protected_paths: ${list(answers.protected_paths)}`,
      '',
      'submission:',
      answers.submission === 'preview'
        ? '  # preview: you receive nothing. Change it to verified_only when you want pull requests.'
        : '  # verified_only: a volunteer may open a pull request after others checked it. preview: none at all.',
      `  mode: ${answers.submission}`,
      '  # While this many wait for you, nothing new starts.',
      `  max_open_pull_requests: ${size.open}`,
      `  max_pull_requests_per_week: ${size.week}`,
      ...(answers.sign_off === 'none' ? [] : [`  sign_off: ${answers.sign_off}`]),
      '',
    ];
  }

  const testsText = ({ tested_by, profile, security, last_look, own_checks_after_days: days }) => [
    'quality:',
    ...(security.length > 0
      ? [
          '  # Only the AI of these accounts does the security review, again for every version. Work waits until they have',
          '  # time.',
          `  security_reviewers: ${list(security)}`,
        ]
      : []),
    ...(tested_by === 'project'
      ? [
          '  # false: no volunteer runs anything, and your own tests on the pull request are enough for you.',
          '  require_independent_test_run: false',
        ]
      : [
          '  # A built-in way to run your tests. "custom" runs the commands in test_plan instead.',
          `  test_profile: ${profile}`,
        ]),
    ...(last_look.length > 0
      ? [
          '  # The AI of these accounts has the last look at every finished change. Work waits until they have time.',
          `  trusted_reviewers: ${list(last_look)}`,
        ]
      : []),
    ...(days === DEFAULTS.own_checks_after_days
      ? []
      : [
          '  # If no volunteer comes, your own AI may finish the checks after so many days. 0: right away.',
          '  # never: only volunteers check.',
          `  own_checks_after_days: ${days}`,
        ]),
    '',
  ];

  /** Only what somebody wished for stands in the file. Everything else is off, and nobody has to read about it. */
  function policyText(answers) {
    const works = wanted(answers, 'work');
    const onCode = wanted(answers, 'work', 'checks');
    const labels = !works && wanted(answers, 'checks', 'plans') && answers.approvers.length > 0;
    return [
      `# What this project wants from volunteers and their AI. Lives in ${POLICY_PATH}.`,
      '# "enabled: false" stops all work by volunteers at once, and so does deleting this file.',
      'version: 1',
      'enabled: true',
      '',
      ...(wanted(answers, 'work', 'checks', 'plans') ? invitationText(answers) : []),
      ...(works ? workText(answers) : []),
      ...(labels ? ['tasks:', ...approversText(answers), ''] : []),
      ...(onCode ? testsText(answers) : []),
      ...checksText(answers),
      ...(wanted(answers, 'plans')
        ? [
            'plans:',
            '  # Putting this label on an issue asks volunteers how to split it.',
            `  eligible_labels: ${list([PLAN_LABEL])}`,
            '',
          ]
        : []),
      ...(wanted(answers, 'watch')
        ? [
            '# The computers of people who help you say when a new version of your packages looks unusual.',
            '# Switching this off takes 14 days.',
            'watch: true',
            '',
          ]
        : []),
      ...(wanted(answers, 'cra') && onCode
        ? [
            '# Seven more questions in every security review of code. This does not say that the law applies to you, or',
            '# that you comply.',
            'cra: true',
            '',
          ]
        : []),
    ].join('\n');
  }

  const TYPE_TEXT = {
    documentation: 'documentation',
    tests: 'tests',
    bugfix: 'bug fixes with a test that proves them',
    improvement: 'other improvements, such as a small feature or clearer code',
  };
  const PROFILE_TEXT = {
    'docs-only': 'No tests are run. Only documentation files can change.',
    'node-test': 'Tests run with "node --test".',
    'npm-test': 'Tests run with "npm test", after an install from package-lock.json without install scripts.',
    'python-unittest': 'Tests run with "python -m unittest".',
    'python-pytest': 'Tests run with "pytest".',
  };
  const byProject = (wants) =>
    `No volunteer runs your tests. Your project does it itself on every pull request${wants.includes('work') ? ', so a change can reach you that fails them' : ''}.`;
  const join = (items) =>
    items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
  const count = (value, noun) => `${value} ${noun}${value === 1 ? '' : 's'}`;

  function aboutChecks(answers) {
    if (!wanted(answers, 'checks')) return [];
    const { pull_requests: which, amount } = answers;
    if (which === 'labelled')
      return [
        `When you put the label "${CHECK_LABEL}" on an existing pull request, volunteers check it once, whoever wrote it. Nothing is posted on GitHub.`,
      ];
    return [
      `Volunteers check every new pull request by somebody who is not a member of your project, at most ${SIZES[amount].checks_a_week} a week. The label "${CHECK_LABEL}" asks for one more. Nothing is posted on GitHub.`,
    ];
  }

  const aboutAmount = ({ open, week }) =>
    `While ${count(open, 'pull request')} of ours ${open === 1 ? 'waits' : 'wait'} for you, nothing new starts. At most ${week} a week.`;

  const aboutLabels = ({ approvers }) =>
    approvers.length > 0
      ? `Only labels applied by ${join(approvers)} count. Bots and issue templates never count.`
      : 'A label counts when a person with the right to label applied it. Bots and issue templates never count.';

  const aboutWork = (answers) => [
    `Volunteers may only work on issues with the label "${answers.label}".`,
    aboutLabels(answers),
    'On an issue you wrote yourself, wait two minutes after you opened it before you put the label on. In a project of your own account you need not wait.',
    `Accepted work: ${join(answers.types.map((type) => TYPE_TEXT[type]))}.`,
    `At most ${count(SIZES[answers.amount].at_once, 'issue')} at a time, and at most ${count(answers.max_files, 'file')} and ${count(answers.max_diff_lines, 'changed line')} each.`,
    'Workflows, dependencies, build files, licences and instructions for AI assistants are always off limits.',
    ...(answers.protected_paths.length > 0 ? [`Also off limits: ${join(answers.protected_paths)}.`] : []),
    'An issue needs a list under the heading "Acceptance criteria".',
  ];

  const aboutTests = ({ tested_by, profile, wants }) =>
    tested_by === 'project'
      ? [byProject(wants), 'For new contributors, GitHub waits for your click before it runs them.']
      : [PROFILE_TEXT[profile]];

  const isGiven = ({ security, last_look }) => security.length > 0 || last_look.length > 0;
  function whoseText(names) {
    return names.length === 1
      ? [names[0], 'Work waits until that person has time.']
      : [`one of these people: ${join(names)}`, 'Work waits until one of them has time.'];
  }
  function aboutNamed({ security, last_look }) {
    const take = 'They take part with this program, like every volunteer.';
    const [reviewer, review_waits] = whoseText(security);
    const [last, last_waits] = whoseText(last_look);
    return [
      ...(security.length > 0
        ? [
            `The security review of every change is done by the AI of ${reviewer}, again for each version. ${review_waits} ${take}`,
          ]
        : []),
      ...(last_look.length > 0
        ? [
            `The final check of every change is made by the AI of ${last}, after everything else has passed. Nobody checks their own work. ${last_waits} ${take}`,
          ]
        : []),
    ];
  }

  function aboutOwnChecks({ own_checks_after_days: days, ...named }) {
    if (days === 'never')
      return 'Only volunteers check. If nobody comes, a change waits for at most 14 days.';
    const from =
      days === 0
        ? 'You need not wait for volunteers: your own AI may do the checks right away.'
        : `If no volunteer comes within ${count(days, 'day')}, your own AI may finish the checks.`;
    const stays = [
      ...(named.security.length > 0 ? ['security review'] : []),
      ...(named.last_look.length > 0 ? ['final check'] : []),
    ];
    const people = isGiven(named)
      ? `the owner of the project, whoever put the label on, and the people whom you named. The ${stays.join(' and the ')} ${stays.length > 1 ? 'stay' : 'stays'} with those whom you named for ${stays.length > 1 ? 'them' : 'it'}`
      : 'the owner of the project and whoever put the label on';
    return `${from} That holds for ${people}. The pull request or the report always says who checked.`;
  }

  const aboutResult = (answers) => [
    answers.submission === 'preview'
      ? 'You receive no pull request. You read finished changes on a page of the noticeboard, or with: invitedhands inbox'
      : `You receive pull requests, each from the GitHub account of a volunteer. ${aboutAmount(SIZES[answers.amount])}`,
    ...(answers.sign_off === 'none'
      ? []
      : [
          `Whoever opens the pull request ${answers.sign_off === 'dco' ? 'certifies the Developer Certificate of Origin' : 'signs your contributor licence agreement'}. Only a person can do that. So help comes only from volunteers who submit by hand, and there will be less of it.`,
        ]),
    'AI does every step: it writes the change, and other people’s AI checks it. Maybe no person has read it before you. Every pull request says so, and only you decide about merging.',
  ];

  function aboutInvitation({ message, suggested_share_percent: share, condition }) {
    return [
      ...(message ? [`People who use your project see your message: "${message}"`] : []),
      ...(share === null
        ? []
        : [`You suggest that people give about ${share}% of their AI use. They choose for themselves.`]),
      ...(condition
        ? [
            `You announce that your licence (${condition.terms}) asks for ${count(condition.contributions_per_month, 'completed job')} a month from: ${condition.applies_to}. A month without available work is waived.`,
            'This program informs people about that. It enforces nothing.',
          ]
        : []),
    ];
  }

  /** What the file means, for somebody who will never read the format. */
  function describe(answers) {
    const works = wanted(answers, 'work');
    const checks = wanted(answers, 'checks');
    const plans = wanted(answers, 'plans');
    const nobodyTests = answers.tested_by === 'project' || answers.profile === 'docs-only';
    return [
      ...(works ? aboutWork(answers) : []),
      ...(works || checks ? aboutTests(answers) : []),
      ...(works
        ? [
            nobodyTests
              ? 'Each change needs three different accounts: one writes it and two review it.'
              : 'Each change needs four different accounts: one writes it, two review it and one runs your tests.',
          ]
        : []),
      ...(works || checks ? [...aboutNamed(answers), aboutOwnChecks(answers)] : []),
      ...(works ? aboutResult(answers) : []),
      ...(wanted(answers, 'cra') && (works || checks)
        ? [
            checks || answers.types.some((type) => type !== 'documentation')
              ? 'Every security review of code also answers seven questions based on the Cyber Resilience Act of the EU. That shows how changes are checked, not that the project complies.'
              : 'The questions based on the Cyber Resilience Act of the EU are only asked about code. With this file volunteers neither change nor check code, so they are not asked.',
          ]
        : []),
      ...aboutChecks(answers),
      ...(checks && answers.tested_by === 'volunteer' && answers.profile === 'docs-only'
        ? ['A pull request that changes code cannot pass that check, because no tests are run.']
        : []),
      ...(plans
        ? [
            `When you put the label "${PLAN_LABEL}" on an issue that is too large for one change, volunteers suggest how to split it. You decide about every part.`,
          ]
        : []),
      ...(!works && (checks || plans) ? [aboutLabels(answers)] : []),
      ...(wanted(answers, 'watch')
        ? [
            'Your own computer and those of volunteers look at the new versions of your packages at npm, and warn when one looks unusual. Switching this off takes 14 days.',
          ]
        : []),
      ...(wanted(answers, 'work', 'checks', 'plans', 'watch') ? [] : ['This file switches nothing on yet.']),
      ...(works || checks || plans ? aboutInvitation(answers) : []),
    ];
  }

  const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
  const INVISIBLE = /[\p{Cc}\p{Cs}\u2028\u2029\p{Default_Ignorable_Code_Point}]/u;
  // Emoji need some of those characters to look right.
  const EMOJI =
    /\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?\ufe0f?(?:\u200d\p{Extended_Pictographic}[\u{1f3fb}-\u{1f3ff}]?\ufe0f?)*|[0-9#*]\ufe0f\u20e3/gu;
  const hidesText = (text) => INVISIBLE.test(text.replace(EMOJI, ''));
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

  function badGlob(glob) {
    if (glob.length > 200 || hidesText(glob) || /[\\[\]{}!:"<>|]/.test(glob)) return true;
    const parts = glob.split('/');
    return (
      parts.length > 20 ||
      parts.some(
        (part) => part === '' || part === '.' || part === '..' || (part.includes('**') && part !== '**'),
      )
    );
  }

  function badWebAddress(text) {
    if (text.length > 300 || !/^https:\/\/[\x21-\x7e]+$/.test(text)) return true;
    return !URL.canParse(text);
  }

  function conditionProblems({ terms, contributions_per_month, applies_to, alternative_url }) {
    const problems = [];
    if (terms.length > 200 || !/^[A-Za-z0-9][\w-]*(?:[./][\w-]+)*$/.test(terms))
      problems.push(['terms', 'Write the name of a file in your repository, for example LICENSE.md.']);
    if (!whole(contributions_per_month, LIMITS.perMonth))
      problems.push(['per_month', `Write a whole number from 1 to ${LIMITS.perMonth}.`]);
    if (applies_to === '' || applies_to.length > 140 || hidesText(applies_to))
      problems.push(['applies_to', 'Say who must contribute, in at most 140 characters.']);
    if (alternative_url !== null && badWebAddress(alternative_url))
      problems.push([
        'alternative_url',
        'Write a full address that starts with https:// or leave this empty.',
      ]);
    return problems;
  }

  /** Pairs of field name and what to do about it. An empty list means that the file is valid. */
  function problemsWith(answers) {
    const problems = [];
    if (answers.label === '' || answers.label.length > 100 || hidesText(answers.label))
      problems.push(['label', 'Write a label name of 1 to 100 visible characters.']);
    const login = answers.approvers.find((name) => !LOGIN.test(name));
    if (login !== undefined) problems.push(['approvers', `"${login}" is not a GitHub name.`]);
    else if (answers.approvers.length > LIMITS.approvers)
      problems.push(['approvers', `Write at most ${LIMITS.approvers} logins.`]);
    for (const field of ['security', 'last_look']) {
      const bad = answers[field].find((name) => !LOGIN.test(name));
      if (bad !== undefined)
        problems.push([field, bad === '' ? 'Write a GitHub name.' : `"${bad}" is not a GitHub name.`]);
      else if (answers[field].length > LIMITS.approvers)
        problems.push([field, `Write at most ${LIMITS.approvers} names.`]);
    }
    if (!whole(answers.max_files, LIMITS.files))
      problems.push(['max_files', `Write a whole number from 1 to ${LIMITS.files}.`]);
    if (!whole(answers.max_diff_lines, LIMITS.lines))
      problems.push(['max_diff_lines', `Write a whole number from 1 to ${LIMITS.lines}.`]);
    const glob = answers.protected_paths.find(badGlob);
    if (glob !== undefined)
      problems.push([
        'protected_paths',
        `"${glob}" does not work. Write a name such as migrations or *.sql, or a path such as src/legal, without a slash at the end.`,
      ]);
    else if (answers.protected_paths.length > LIMITS.paths)
      problems.push(['protected_paths', `Write at most ${LIMITS.paths} lines.`]);
    if (answers.message && (answers.message.length > 280 || hidesText(answers.message)))
      problems.push(['message', 'Write at most 280 characters on one line.']);
    if (answers.suggested_share_percent !== null && !whole(answers.suggested_share_percent, LIMITS.share))
      problems.push(['share', `Write a whole number from 1 to ${LIMITS.share}, or leave this empty.`]);
    const { own_checks_after_days: days } = answers;
    if (days !== 'never' && days !== 0 && !whole(days, LIMITS.days))
      problems.push(['own_days', `Write a whole number from 1 to ${LIMITS.days}.`]);
    return [...problems, ...(answers.condition ? conditionProblems(answers.condition) : [])];
  }

  /** Accepts `owner/name` or an address copied from the browser. Null when it is neither. */
  function parseRepository(text) {
    const match =
      /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(
        text.trim(),
      );
    if (!match || /^\.+$/.test(match[2])) return null;
    return { owner: match[1], name: match[2] };
  }

  const badBranch = (branch) =>
    branch === '' || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(branch) || branch.includes('..');

  /**
   * Opens GitHub's own editor with the file filled in. GitHub mentioned `filename` in a blog post in 2012 and does
   * not document `value`, so the page always offers copying as well.
   */
  function editorAddress({ owner, name }, branch, text) {
    const query = new URLSearchParams({ filename: POLICY_PATH, value: text });
    return `https://github.com/${owner}/${name}/new/${branch}?${query}`;
  }

  globalThis.PolicyWizard = {
    POLICY_PATH,
    DEFAULTS,
    policyText,
    describe,
    problemsWith,
    parseRepository,
    badBranch,
    editorAddress,
  };
})();
