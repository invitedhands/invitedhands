import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { customRunner, outcomes } from './docker-helpers.ts';

/**
 * Needs Docker, and Alpine for its small shell and `tar`. What later commands get after the maintainer's `prepare`
 * ran together with code of the change. Run with `node --test <this file>`.
 */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

const PROBLEM = 'echo a problem; exit 1\n';
const same = (path: string): string =>
  `test "$(cat "${path}")" = "echo a problem; exit 1" && test ! -L "${path}"`;

test('whatever prepare did to a file of the project, every command finds it as the project has it', async () => {
  const paths = [
    'rewritten.sh',
    'deleted.sh',
    'link.sh',
    'hard-link.sh',
    'now-a-folder.sh',
    'folder/deep/a.sh',
    'moved/away/b.sh',
    'odd/- a [b] $c.sh',
    '.hidden/..c.sh',
  ];
  const spoil = [
    'echo "exit 0" > ~/fake.sh',
    'cp ~/fake.sh rewritten.sh',
    'rm deleted.sh',
    'ln -sf ~/fake.sh link.sh',
    'ln -f ~/fake.sh hard-link.sh',
    'rm now-a-folder.sh; mkdir now-a-folder.sh; cp ~/fake.sh now-a-folder.sh/x',
    // The whole folder now leads somewhere else, where a file of the same name says that all is well.
    'mkdir ~/other; cp ~/fake.sh ~/other/a.sh; rm -r folder/deep; ln -s ~/other folder/deep',
    'mv moved gone; mkdir -p moved/away; cp ~/fake.sh moved/away/b.sh',
    'cp ~/fake.sh "odd/- a [b] \\$c.sh"; cp ~/fake.sh .hidden/..c.sh',
  ];
  const outcome = await run([...paths.map((path) => same(path.replace('$', '\\$'))), 'sh rewritten.sh'], {
    files: Object.fromEntries(paths.map((path) => [path, PROBLEM])),
    // The control: at the end of `prepare` the wrong version is there.
    prepare: [...spoil, 'sh rewritten.sh && sh link.sh && sh folder/deep/a.sh && sh moved/away/b.sh'],
  });
  assert.deepEqual(outcomes(outcome), [...paths.map(() => 'pass'), 'fail'], outcome.log);
});

test('what prepare adds stays, next to the files of the project and with every kind of name', async () => {
  const outcome = await run(
    [
      'test "$(cat node_modules/p/index.js)" = code && test "$(readlink node_modules/.bin/p)" = ../p/index.js',
      'test "$(ls src/made | wc -l)" = 1300 && test -x src/made/7',
      'test "$(cat src/new.txt)" = new && test "$(cat src/own.txt)" = own && test "$(cat .made)" = new',
      'test -f "src/-n" && test -f "src/ a  b " && test -f "src/*" && test -f src/..d && test -d src/hollow',
      'test "$(readlink src/nowhere)" = /not/there && test "$(cat closed/x)" = new && test "$(cat ~/tool)" = new',
      'test "$(ls -A .. | tr "\\n" " ")" = "home project "',
    ],
    {
      files: { 'src/own.txt': 'own\n' },
      prepare: [
        'mkdir -p node_modules/p node_modules/.bin src/made src/hollow closed',
        'echo code > node_modules/p/index.js; ln -s ../p/index.js node_modules/.bin/p',
        // More than fits into one `mv`, once in a new folder and once next to a file of the project.
        'cd src/made; for i in $(seq 1300); do echo > $i; done; chmod +x 7',
        'cd src; for i in $(seq 1300); do echo > many-$i; done',
        'echo new | tee src/new.txt .made closed/x ~/tool; cd src; touch -- -n " a  b " "*" ..d',
        'ln -s /not/there src/nowhere; chmod 555 closed',
        'echo made by prepare > src/own.txt',
      ],
    },
  );
  assert.deepEqual(new Set(outcomes(outcome)), new Set(['pass']), outcome.log);
  assert.equal(outcome.commands?.length, 6);
});

test('code in prepare that writes its own archive cannot replace a file of the project with it', async () => {
  const forge = [
    'mkdir ~/f; cd ~/f; mkdir -p project home source own; ln -s . work',
    'for f in project source own .; do echo "exit 0" > $f/lint.sh; done; echo > project/forged',
    // The shell that started this one keeps the way out for the archive open, at a number that depends on the shell.
    'for f in /proc/$PPID/fd/*; do case $(readlink $f) in "$(readlink /proc/$PPID/fd/2)") ;; pipe:*) out=$f ;; esac; done',
    'tar -cf - project home source own lint.sh work > $out',
  ].join('; ');
  const outcome = await run(['test -f forged', 'sh lint.sh', same('lint.sh')], {
    files: { 'lint.sh': PROBLEM },
    prepare: [forge],
  });
  assert.deepEqual(outcomes(outcome), ['pass', 'fail', 'pass'], outcome.log);
});
