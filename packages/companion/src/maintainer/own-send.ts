import { PRODUCT } from '@invitedhands/protocol';
import { CliError, EXIT } from '../errors.ts';
import type { Person } from '../flow/person.ts';
import { askAuthor, askToSign } from '../flow/signing.ts';
import { whileWanted, whyStopped } from '../flow/stop.ts';
import {
  type OwnResult,
  type OwnUpload,
  type PreparedUpload,
  prepareUpload,
  uploadOwn,
} from '../own/index.ts';
import { safe } from '../terminal.ts';
import { atATerminal, type OwnDesk } from './own-desk.ts';
import { allowLogin } from './own-settings.ts';
import type { OwnEntry } from './own-store.ts';
import { isStillTheirs } from './own-was-it-you.ts';
import { uploadLines } from './own-words.ts';

/** The way of a finished change to the project. Nothing goes up without a yes to exactly the change that was shown. */

export type Written = Extract<OwnResult, { outcome: 'written' }>;

/** Null when Git has to ask the person for their login. */
export async function whatGoesUp(
  desk: OwnDesk,
  person: Person,
  result: Written,
): Promise<PreparedUpload | null> {
  const { gh } = desk.ctx.deps;
  const before = desk.store.project(desk.repository);
  if (!gh || !before) return null;
  const why = 'With it, a finished change becomes a pull request with one yes.';
  const { github_login } = await allowLogin(desk, person, before, why);
  return github_login ? prepareUpload(result, { gh }) : null;
}

/** Without `gh`, Git asks the person for their login itself, and that works only at a terminal. */
export async function uploadByHand(
  desk: OwnDesk,
  person: Person,
  entry: OwnEntry,
  result: Written,
): Promise<boolean> {
  if (!atATerminal(person))
    return desk.tell(person, 'Without the program "gh", the upload works only in a terminal.', [
      `Git asks you for your login there. Type: ${PRODUCT.bin} do`,
      'The change stays here.',
    ]);
  const author = await askAuthor(person, await desk.ctx.deps.gitIdentity());
  if (!author) return desk.tell(person, 'Nothing was uploaded. The change stays here.');
  const prepared = await prepareUpload(result, { author });
  if (!prepared.ok) return desk.tell(person, `${safe(prepared.why, 500)} Nothing was uploaded.`);
  const answer = await person.choose({
    facts: uploadLines(prepared.upload),
    ask: `Should exactly this go up to ${desk.name}?`,
    choices: [
      { value: 'yes', label: 'Yes, upload it' },
      { value: 'no', label: 'No, it stays here' },
    ],
  });
  if (answer === 'yes') return sendUp(desk, person, entry, prepared.upload, desk.ctx.deps.now());
  person.tell('It stays here. Nothing was uploaded.');
  return answer !== null;
}

/** `at`: the moment of the yes to this change. Other questions can come after it, and it does not last for ever. */
export async function sendUp(
  desk: OwnDesk,
  person: Person,
  entry: OwnEntry,
  upload: OwnUpload,
  at: number,
): Promise<boolean> {
  const { deps } = desk.ctx;
  const stays = (why: string): Promise<boolean> => desk.tell(person, `${why} The change stays here.`);
  const signs = await askToSign(person, upload.sign_off, desk.name);
  if (!signs) return stays('Without that, it cannot go up.');
  const prepareBranch = await deps.prepareOwnBranch?.();
  if (!prepareBranch) throw new CliError(EXIT.setup, 'Git is not installed, and the upload needs it.');
  const barred = desk.ctx.configs.load() ? whyStopped(desk.ctx) : null;
  if (barred) return stays(`In the meantime ${barred}. Nothing was uploaded.`);
  const project = desk.store.project(desk.repository);
  if (!project || !(await isStillTheirs(desk, person, project))) return true;
  return whileWanted(person, async (signal) => {
    const done = await uploadOwn(
      upload,
      { digest: upload.digest, at, signs },
      {
        ...(deps.gh && upload.login !== null ? { gh: deps.gh } : {}),
        ...{ fetch: deps.fetch, prepareBranch, now: deps.now, signal, checkout: desk.ctx.deps.cwd },
        onProgress: (message) => person.tell(`  ${safe(message, 200)}`),
      },
      ...(deps.rehearsal ? [deps.rehearsal.upload_to] : []),
    );
    if (done.outcome === 'not_uploaded') return stays(safe(done.why, 500));
    const number = done.outcome === 'opened' ? done.number : null;
    desk.store.save({
      ...entry,
      ...{ result: null, progress: null, files: null },
      uploaded: { at: deps.now(), url: done.url, number },
    });
    return tellUploaded(desk, person, upload, done);
  });
}

function tellUploaded(
  desk: OwnDesk,
  person: Person,
  { body }: OwnUpload,
  done: Exclude<Awaited<ReturnType<typeof uploadOwn>>, { outcome: 'not_uploaded' }>,
): Promise<boolean> {
  if (done.outcome === 'opened')
    return desk.tell(person, `The pull request is open: ${done.url}`, [
      ...done.notes.map((note) => `  ${safe(note, 300)}`),
      'You merge it at GitHub, or close it.',
    ]);
  return desk.tell(person, 'The change is in your project as a new branch.', [
    ...(done.why ? [safe(done.why, 500)] : []),
    'Open the pull request with this link:',
    `  ${done.url}`,
    ...(done.paste_body ? ['The text is too long for a link. Copy it from here:', '', body] : []),
  ]);
}
