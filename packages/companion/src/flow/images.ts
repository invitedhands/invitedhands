import { PRODUCT } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import type { Sandbox } from '../contracts.ts';
import { CliError, EXIT, messageOf } from '../errors.ts';
import { findProgram } from '../platform/index.ts';
import type { JobOptions } from '../runner-port.ts';
import { SandboxError } from '../sandbox/errors.ts';
import { inGB } from '../sandbox/image-limits.ts';
import type { PulledImage, RemovedImage } from '../sandbox/pulled-images.ts';
import { plural, safe } from '../terminal.ts';
import type { Person } from './person.ts';

/**
 * Container images are by far the largest thing that this program puts on a computer. So they leave it again after each job,
 * unless a person who runs tests chose to keep them.
 */

/**
 * The same question for a volunteer and for a maintainer who tries their own tests. No answer means no. What happens
 * then looks like any other failure from outside, so `onNo` lets the caller say what it really was.
 */
export function askForImage(
  person: Pick<Person, 'choose'>,
  keeps: boolean,
  onNo: () => void,
  otherwise = 'It is removed again afterwards.',
): NonNullable<JobOptions['confirm_download']> {
  return async ({ name, bytes, disk_bytes }) => {
    const answer = await person.choose({
      facts: [
        `This needs a large download that is not on this computer yet. It is a container image, which is what a test container is made from: ${safe(name, 200)}`,
        `Download: ${inGB(bytes)}. On your disk: about ${inGB(disk_bytes)}.`,
        keeps ? 'It stays there for the next time, as you chose.' : otherwise,
      ],
      brief: [
        `The tests need a container image that is not on this computer yet. It takes about ${inGB(disk_bytes)} on your disk. ${keeps ? 'It stays there, as you chose.' : otherwise}`,
      ],
      ask: `Download ${inGB(bytes)} now?`,
      choices: [
        { value: 'yes', label: 'Yes, download it' },
        { value: 'no', label: 'No, stop here' },
      ],
    });
    if (answer !== 'yes') onNo();
    return answer === 'yes';
  };
}

export interface ImageStore {
  pulledImages(): Promise<PulledImage[]>;
  removePulledImages(): Promise<RemovedImage[]>;
}

const keepsImages = (sandbox: Sandbox): sandbox is Sandbox & ImageStore => 'pulledImages' in sandbox;

/** Null when no container program is on this computer, and then there are no images either. */
async function withStore<T>(ctx: Context, use: (store: ImageStore) => Promise<T>): Promise<T | null> {
  if (!['docker', 'podman'].some((name) => findProgram(name, ctx.deps))) return null;
  const runner = await ctx.deps.runner();
  try {
    const sandbox = await runner.sandbox();
    return keepsImages(sandbox) ? await use(sandbox) : null;
  } catch (error) {
    // Docker is installed but does not run, for example.
    if (!(error instanceof SandboxError)) throw error;
    throw new CliError(
      EXIT.setup,
      `The container program on this computer does not answer: ${safe(error.message, 300)}. Start it and try again. Nothing was removed.`,
    );
  } finally {
    await runner.close().catch(() => undefined);
  }
}

/** Only images that are here because of us. Fails when the container program does not answer. */
const ourImages = async (ctx: Context): Promise<PulledImage[]> =>
  (await withStore(ctx, (store) => store.pulledImages())) ?? [];

/** The same for a list that must not fail, because the files can be removed anyway. Null means that nobody knows. */
export const imagesIfKnown = (ctx: Context): Promise<PulledImage[] | null> =>
  ourImages(ctx).catch(() => null);

export const IMAGES_UNKNOWN = `The container program on this computer does not answer, so nobody can say whether container images are left. Once it runs, "${PRODUCT.bin} uninstall" lists and removes them.`;

export const removeOurImages = async (ctx: Context): Promise<RemovedImage[]> =>
  (await withStore(ctx, (store) => store.removePulledImages())) ?? [];

/** For somebody who chose to keep them. Null when nobody knows how many there are. */
export async function keptNow(ctx: Context, config: Config): Promise<string | null> {
  if (!config.keep_images) return null;
  const found = await imagesIfKnown(ctx);
  return found && (found.length === 0 ? 'nothing yet' : imageSum(found).replace(/\.$/, ''));
}

/** What was kept leaves as soon as the person does not want it any more. */
export async function dropKept(ctx: Context, before: Config | null, after: Config): Promise<string[]> {
  if (!before?.keep_images || after.keep_images) return [];
  try {
    return removalLines(await removeOurImages(ctx));
  } catch (error) {
    return [messageOf(error)];
  }
}

const nameOf = ({ image }: PulledImage): string => safe(image.replace(/@.*$/, ''), 200);
export const imageLine = (image: PulledImage): string => `${nameOf(image)}, ${inGB(image.bytes)}`;

/** Images can share parts, so the sum is the most that it can be. */
export const imageSum = (images: PulledImage[]): string =>
  `${plural(images.length, 'image')}, together at most ${inGB(images.reduce((sum, { bytes }) => sum + bytes, 0))}.`;

const STAYS: Record<Exclude<RemovedImage['outcome'], 'removed'>, string> = {
  in_use: 'a container still uses it',
  yours_too: 'you use it yourself as well',
};

export function removalLines(images: RemovedImage[]): string[] {
  const removed = images.filter(({ outcome }) => outcome === 'removed');
  return [
    ...(images.length > 0 ? [`Removed ${plural(removed.length, 'container image')}.`] : []),
    ...images.flatMap((image) =>
      image.outcome === 'removed' ? [] : [`${nameOf(image)} stays, because ${STAYS[image.outcome]}.`],
    ),
  ];
}
