import { z } from 'zod';
import { ask, type Engine, parseJson } from './engine.ts';

/**
 * Which images on this computer are there because of us. The note is kept by the engine itself, as a second name of the
 * image: a file of ours would still list an image after the person had removed it and fetched it again on their own.
 */

const PREFIX = 'localhost/invitedhands/pulled/';

/** `docker.io/library/a:1@sha256:0f…` becomes `localhost/invitedhands/pulled/docker.io/library/a:sha256-0f…`. */
export function markOf(image: string): string {
  const [name = '', digest = ''] = image.split('@');
  // A colon is not allowed inside a name, so the port of a registry is written in another way.
  const plain = name.replace(/:[^/:]*$/, '').replace(/^([^/]+):(\d+)\//, '$1__$2/');
  return `${PREFIX}${plain}:${digest.replace(':', '-')}`;
}

function imageOf(mark: string): string | null {
  if (!mark.startsWith(PREFIX)) return null;
  const [, name, hex] = /^(.+):sha256-([0-9a-f]{64})$/.exec(mark.slice(PREFIX.length)) ?? [];
  return name ? `${name.replace(/^([^/]+)__(\d+)\//, '$1:$2/')}@sha256:${hex}` : null;
}

/** Only for an image that was not here before. If this fails, the image stays and is not listed as ours. */
export async function markPulled(engine: Engine, image: string): Promise<void> {
  await ask(engine.file, ['image', 'tag', image, markOf(image)], engine.env);
}

export interface PulledImage {
  /** Name and digest. */
  image: string;
  /** What it takes on the disk. Images can share parts, so removing it may free less. */
  bytes: number;
}

const Details = z.looseObject({
  Size: z.number().default(0),
  RepoTags: z.array(z.string()).nullish(),
  RepoDigests: z.array(z.string()).nullish(),
});

/** Null when the image is not on this computer. */
export async function inspectImage<T>(engine: Engine, name: string, schema: z.ZodType<T>): Promise<T | null> {
  const args = ['image', 'inspect', '--format', '{{json .}}', name];
  const answer = await ask(engine.file, args, engine.env);
  return answer.code === 0 ? parseJson(schema, answer.stdout.toString('utf8')) : null;
}

export async function pulledImages(engine: Engine): Promise<PulledImage[]> {
  const args = ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'];
  const listed = await ask(engine.file, args, engine.env);
  const names = new Set(listed.code === 0 ? listed.stdout.toString('utf8').split('\n') : []);
  const found: PulledImage[] = [];
  for (const mark of names) {
    const image = imageOf(mark.trim());
    const details = image && (await inspectImage(engine, mark.trim(), Details));
    if (image && details) found.push({ image, bytes: details.Size });
  }
  return found.sort((a, b) => a.image.localeCompare(b.image));
}

export interface RemovedImage extends PulledImage {
  /** `in_use`: by a container. `yours_too`: the person gave it a name or fetched it as well, so it is theirs now. */
  outcome: 'removed' | 'in_use' | 'yours_too';
}

/** Removes the images that we pulled and nobody else uses. Never forces anything. */
export async function removePulledImages(engine: Engine): Promise<RemovedImage[]> {
  const done: RemovedImage[] = [];
  for (const pulled of await pulledImages(engine))
    done.push({ ...pulled, outcome: await removePulledImage(engine, pulled.image) });
  return done;
}

export async function removePulledImage(engine: Engine, image: string): Promise<RemovedImage['outcome']> {
  const mark = markOf(image);
  const details = await inspectImage(engine, mark, Details);
  const own = `@${image.split('@')[1]}`;
  const names = [...(details?.RepoTags ?? []), ...(details?.RepoDigests ?? [])];
  // Engines leave out `docker.io/library/` when they show a name.
  const ours = (name: string): boolean =>
    name === mark || name === `${mark.replace(/:[^:]*$/, '')}${own}` || sameImage(name, image);
  await ask(engine.file, ['image', 'rm', mark], engine.env);
  if (names.some((name) => !ours(name))) return 'yours_too';
  await ask(engine.file, ['image', 'rm', image], engine.env);
  if (!(await inspectImage(engine, image, Details))) return 'removed';
  // A container still needs it. It stays ours, for the next time.
  await markPulled(engine, image);
  return 'in_use';
}

/** Engines show a digest without the tag: `node:24@sha256:…` is listed as `node@sha256:…`. */
const sameImage = (shown: string, image: string): boolean => {
  const untagged = (name: string): string => name.replace(/:[^/:@]*(?=@)/, '');
  return [image, image.replace(/^docker\.io\//, ''), image.replace(/^docker\.io\/library\//, '')]
    .map(untagged)
    .includes(untagged(shown));
};
