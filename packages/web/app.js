/** Reads the form, shows the file. Nothing is stored, and nothing is sent. */
(() => {
  const { DEFAULTS, POLICY_PATH, ...wizard } = globalThis.PolicyWizard;
  const byId = (id) => document.getElementById(id);
  const form = byId('questions');
  const chosen = (name) => form.elements.namedItem(name).value;
  const typed = (id) => byId(id).value.trim();
  const marked = (id) => byId(id).checked;
  const words = (text) => text.split(/[\s,]+/).filter(Boolean);
  const KINDS = ['documentation', 'tests', 'bugfix', 'improvement'];
  const WANTS = ['work', 'checks', 'plans', 'watch', 'cra'];

  const NO_FILE = 'This help needs no file in your project.';

  let shown = [];
  let current = '';

  const readWants = () => WANTS.filter((want) => marked(`want-${want}`));
  const readTypes = () => KINDS.filter((kind) => marked(`type-${kind}`));
  /** Whether the wanted work needs tests. Checks of pull requests ask for them as well, but can do without. */
  const testsNeeded = (wants) =>
    wants.includes('work') && readTypes().some((kind) => kind !== 'documentation');

  const logins = (id) => [...new Set(words(typed(id)).map((name) => name.replace(/^@/, '')))];
  /** Whoever chose somebody and names nobody has to hear it, so that is one empty name. */
  function whoseAi(name) {
    if (chosen(`whose_${name}`) === 'anybody') return [];
    const names = logins(name);
    return names.length === 0 ? [''] : names;
  }

  /** An empty field is no number, and not "right away". */
  function daysForVolunteers() {
    const choice = chosen('own_checks');
    if (choice === 'never') return choice;
    const days = choice === 'other' ? typed('own_days') : choice;
    return days === '' ? Number.NaN : Number(days);
  }

  function readAnswers() {
    const wants = readWants();
    const runs = testsNeeded(wants) || wants.includes('checks');
    const tested_by = runs ? chosen('tested_by') : 'volunteer';
    const submission = wants.includes('work') ? chosen('submission') : 'preview';
    const share = typed('share');
    return {
      ...DEFAULTS,
      wants,
      types: readTypes(),
      // While nothing is sent, nobody is asked how much may arrive.
      amount: submission === 'preview' ? 'one' : chosen('amount'),
      pull_requests: chosen('pull_requests'),
      tested_by,
      profile: tested_by === 'volunteer' && runs ? chosen('profile') : 'docs-only',
      submission,
      approvers: logins('approvers'),
      label: typed('label'),
      max_files: Number(typed('max_files')),
      max_diff_lines: Number(typed('max_diff_lines')),
      protected_paths: byId('protected_paths')
        .value.split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
      sign_off: chosen('sign_off'),
      own_checks_after_days: daysForVolunteers(),
      security: whoseAi('security'),
      last_look: whoseAi('last_look'),
      message: typed('message') || null,
      suggested_share_percent: share === '' ? null : Number(share),
      condition:
        chosen('ask') === 'condition'
          ? {
              terms: typed('terms'),
              contributions_per_month: Number(typed('per_month')),
              applies_to: typed('applies_to'),
              alternative_url: typed('alternative_url') || null,
            }
          : null,
    };
  }

  function findProblems(answers, repository) {
    const problems = wizard.problemsWith(answers);
    if (answers.wants.includes('work') && answers.types.length === 0)
      problems.push(['type', 'Mark at least one kind of work.']);
    if (typed('repository') !== '' && !repository)
      problems.push(['repository', 'Write it as owner/name, for example octocat/hello-world.']);
    if (wizard.badBranch(typed('branch'))) problems.push(['branch', 'Write the name of your main branch.']);
    return problems;
  }

  function showProblems(problems) {
    for (const message of form.querySelectorAll('.problem')) {
      const id = message.id.replace(/-problem$/, '');
      const text = problems.find(([field]) => field === id)?.[1] ?? '';
      if (message.textContent !== text) message.textContent = text;
      byId(id).setAttribute('aria-invalid', String(text !== ''));
    }
  }

  function showFile(text) {
    const lines = text.trimEnd().split('\n');
    const before = new Set(shown);
    byId('file').replaceChildren(
      ...lines.map((line) => {
        const row = document.createElement('span');
        row.textContent = `${line}\n`;
        if (line.trimStart().startsWith('#')) row.className = 'comment';
        // Marks what the last answer changed, so that cause and effect are visible.
        if (shown.length > 0 && line !== '' && !before.has(line)) row.classList.add('changed');
        return row;
      }),
    );
    shown = lines;
  }

  function showActions(problems, repository) {
    const ready = problems.length === 0;
    byId('blocked').hidden = ready;
    byId('blocked').textContent = ready
      ? ''
      : `Please correct ${problems.length === 1 ? 'one answer' : `${problems.length} answers`} above first.`;
    byId('actions').hidden = !ready;
    byId('open').hidden = !repository;
    byId('open-hint').hidden = repository !== null;
    byId('labels').hidden = !repository;
    byId('list').href = repository ? `list.html#${repository.owner}/${repository.name}` : 'list.html';
    if (!ready || !repository) return;
    byId('open').href = wizard.editorAddress(repository, typed('branch'), current);
    byId('open').textContent = `Open this file in ${repository.owner}/${repository.name}`;
    byId('labels').href = `https://github.com/${repository.owner}/${repository.name}/labels`;
  }

  /** The help with the law of the EU is a page of the program, so it alone makes no file. */
  function showNothing(wants) {
    const some = wants.some((want) => want !== 'cra');
    byId('nothing').hidden = some;
    byId('nothing').textContent =
      wants.length > 0 ? NO_FILE : 'Your file appears here as soon as you choose something.';
    byId('path').hidden = !some;
    byId('file').hidden = !some;
  }

  /** Nothing else, whatever was marked before. */
  const only = (wanted) => () => {
    for (const want of WANTS) byId(`want-${want}`).checked = want === wanted;
    update();
  };

  function update() {
    const repository = wizard.parseRepository(typed('repository'));
    const wants = readWants();
    for (const part of document.querySelectorAll('[data-for]'))
      part.hidden = !part.dataset.for.split(' ').some((want) => wants.includes(want));
    const needed = testsNeeded(wants);
    byId('no-tests').hidden = needed;
    // Work on tests or bugs needs tests, so an answer that is no longer offered must not stay chosen.
    if (needed && chosen('profile') === 'docs-only') form.elements.namedItem('profile').value = 'node-test';
    const answers = readAnswers();
    const runs = needed || wants.includes('checks');
    byId('who-question').hidden = !runs;
    byId('tests-question').hidden = !runs || answers.tested_by === 'project';
    byId('amount-question').hidden = answers.submission === 'preview';
    byId('kind').hidden = !wants.includes('work') || answers.types.length === 1;
    byId('named').hidden = answers.last_look.length + answers.security.length === 0;
    showNothing(wants);
    byId('condition-details').hidden = answers.condition === null;
    byId('days-question').hidden = chosen('own_checks') !== 'other';
    for (const name of ['security', 'last_look'])
      byId(`${name}-names`).hidden = chosen(`whose_${name}`) === 'anybody';
    const problems = findProblems(answers, repository);
    showProblems(problems);
    const text = wizard.policyText(answers);
    if (text !== current) {
      current = text;
      showFile(text);
      byId('meaning').replaceChildren(
        ...wizard.describe(answers).map((line) => {
          const item = document.createElement('li');
          item.textContent = line;
          return item;
        }),
      );
      byId('done').textContent = '';
    }
    for (const name of document.querySelectorAll('.label-name')) name.textContent = answers.label;
    showActions(problems, repository);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(current);
      byId('done').textContent = 'Copied.';
    } catch {
      // A page opened from disk may not use the clipboard, so leave the text selected instead.
      getSelection().selectAllChildren(byId('file'));
      byId('done').textContent =
        'Your browser did not allow copying. The file is selected: press Ctrl+C or Cmd+C.';
    }
  }

  function download() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([current], { type: 'application/yaml' }));
    link.download = POLICY_PATH.split('/').at(-1);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    byId('done').textContent = `Downloaded. Put it in your repository as ${POLICY_PATH}.`;
  }

  form.addEventListener('input', update);
  form.addEventListener('submit', (event) => event.preventDefault());
  byId('protect').addEventListener('click', only('watch'));
  byId('only-checks').addEventListener('click', only('checks'));
  byId('copy').addEventListener('click', copy);
  byId('download').addEventListener('click', download);
  byId('page').hidden = false;
  update();
})();
