import { mayHelp, type TaskStatus } from '@invitedhands/protocol';
import { openCertificate } from '@invitedhands/protocol/certificate';
import type { BoardClient } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { type Candidate, isReady } from '../flow/release.ts';
import { type SignedIn, whyNoLogin } from '../github-login.ts';
import { isNameTaken } from '../names.ts';
import { isChosen, isIgnored } from '../repositories.ts';
import type { SentFor } from '../state/sent.ts';
import { whyNotAtGitHub } from './compare.ts';
import { allowsOpening, MOST_A_DAY, NOT_OURS, notFromHere, openReady, refuse, startOpening } from './open.ts';

/**
 * The pull request of a finished change that somebody else wrote and did not open within a day. Nobody here has seen it
 * before, and it goes out under the name of this person. So the service is believed nothing: the reviews are decided
 * again, GitHub has to show who signed them, and the job has to be what stands in the project. Somebody who is not of
 * the project has to have read it, or this account would carry what nobody else has ever seen. The text and the commit
 * say who wrote it.
 */

const DAY = 24 * 60 * 60 * 1000;
/** The service takes no more of them. */
const MOST_PROJECTS = 100;

/** Two answers: the one for the login, and one of its own, because the change comes from somebody else. */
const allowsOpeningForOthers = (config: Config): boolean =>
  allowsOpening(config) && typeof config.consent.open_for_others === 'number';

const jobOf = (board: string, { task_id }: TaskStatus, candidate: string): SentFor => ({
  ...{ board, task_id, candidate },
  role: 'implementer',
});

/**
 * The change whose turn this computer has, or null. As long as that lasts, the service gives the same answer to the
 * second program, which asks again because it takes nothing from the first one but the name of the change.
 */
async function turnOf(ctx: Context, client: BoardClient): Promise<TaskStatus | null> {
  const config = ctx.requireConfig();
  const helps = (repo: { owner: string; name: string }): boolean =>
    !isIgnored(config, repo) && !isNameTaken(config, repo) && (config.any_project || isChosen(config, repo));
  const chosen = config.projects.filter(helps).slice(0, MOST_PROJECTS);
  if (!config.any_project && chosen.length === 0) return null;
  const { opening } = await client.opening(
    config.any_project ? [] : chosen.map(({ owner, name }) => ({ owner, name })),
  );
  if (!opening) return null;
  if (helps(opening.task.repository)) return opening.task;
  await client.notSent(opening.task.task_id);
  return null;
}

/** Asks for one and starts the program that opens it. What came of it in one sentence, or null when there was none. */
export async function openOneForOthers(ctx: Context, config: Config): Promise<string | null> {
  const { system, gh } = ctx.deps;
  if (!allowsOpeningForOthers(config) || !system || !gh) return null;
  const now = ctx.deps.now();
  const { failed } = ctx.notices.load().for_others;
  // Each turn that comes to nothing is one less for the change. So this computer rests when something is wrong with it,
  // and goes on when it was only about one change.
  if (failed && Math.abs(now - failed.at) < DAY) return null;
  if (ctx.sent.openedSince(now - DAY) >= MOST_A_DAY) return null;
  const identity = await ctx.requireIdentity(config);
  const no_login = await whyNoLogin(ctx, identity.enrolled.login);
  if (no_login !== null) return no_login;
  const status = await turnOf(ctx, ctx.client(identity.board, identity));
  if (!status?.candidate_digest) return null;

  const name = `${status.repository.owner}/${status.repository.name}`;
  const { why, only_this } = await startOpening(system, status.candidate_digest);
  const opened = ctx.notices.load().for_others.opened.find(({ task_id }) => task_id === status.task_id);
  if (opened)
    return `Pull request #${opened.number} was opened at ${name}. ${opened.written_by} wrote the change.`;
  if (!only_this)
    ctx.notices.update(({ for_others }) => {
      for_others.failed = { at: now, why: `${name}: ${why}`.slice(0, 400) };
    });
  return `A finished change of somebody else for ${name} could not be opened: ${why}`;
}

/** Opens it, or throws with the reason. */
export async function openForOthers(ctx: Context, digest: string): Promise<void> {
  const config = ctx.requireConfig();
  if (!allowsOpeningForOthers(config)) notFromHere(NOT_OURS);
  const identity = await ctx.requireIdentity(config);
  const client = ctx.client(identity.board, identity);
  const status = await turnOf(ctx, client);
  if (status?.candidate_digest !== digest) return notFromHere(NOT_OURS);
  if (!isReady(status) || status.simulated) refuse('This change is not ready.');
  const { login } = identity.enrolled;
  await openReady(ctx, {
    ...{ client, identity, status, job: jobOf(identity.board, status, digest) },
    others: (github, shown) =>
      confirmAtGitHub(ctx, github, { board: client.origin, key: identity.enrolled.board_key, login }, shown),
  });
}

/** What a service that was taken over cannot make up. Throws when GitHub does not show all of it. */
export async function confirmAtGitHub(
  ctx: Context,
  github: SignedIn,
  { board, key, login }: { board: string; key: string; login: string },
  { evidence, written_by: writer }: Candidate,
): Promise<void> {
  const { task } = evidence;
  const same = (one: string | null | undefined, other: string): boolean =>
    one?.toLowerCase() === other.toLowerCase();
  if (writer === null || same(writer, login))
    return refuse('Your own account wrote this change, so only the computer that wrote it can send it.');
  if (!mayHelp(task.policy, login))
    refuse('This project names the people who may work for it, and you are not one of them.');
  const other = await whyNotAtGitHub(ctx.deps.fetch, task);
  if (other) refuse(`It was not opened, because ${other.why}.`);
  // Only the board knows which setups it approved. A statement that names another one counts for nothing.
  const certificate = await openCertificate(evidence.certificate, key);
  if (!certificate) return refuse('It was not opened, because its certificate is not signed by the board.');
  const recipes = [certificate.recipe_digest, ...(certificate.other_recipes ?? [])];
  const { confirmSigners } = await import('@invitedhands/github');
  const who = await confirmSigners(evidence, {
    // Only a proof that is there now counts. One that is gone and one that never was look the same.
    ...{ board, recipes, gone_counts: false, until: ctx.deps.now() },
    ask: (path) => github.ask(path),
  });
  if (who.result !== 'confirmed' || !same(who.writer?.login, writer))
    refuse('It was not opened, because GitHub does not show who wrote this change and who checked it.');
  // The board has the same rule. A name in the policy changes nothing here: a project can name anybody, also without
  // asking them.
  if (!who.outside)
    refuse(
      'Nobody from outside the project has reviewed this change, so it does not go out under your name.',
    );
}
