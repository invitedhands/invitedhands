import { IMAGE_REGISTRIES } from '@invitedhands/protocol';
import { z } from 'zod';
import { neutralFolder } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';
import { untilStopped } from '../runner/until-stopped.ts';
import { ask, type Engine, parseJson } from './engine.ts';
import { SandboxError } from './errors.ts';
import { diskNeed, type Free, freeSpace, IMAGE_LIMITS, type ImageLimits, inGB } from './image-limits.ts';
import { inspectImage, markPulled } from './pulled-images.ts';

/** Official multi-platform images, pinned by index digest. Updating one is a reviewed code change. */
export const IMAGES = {
  /** node:24-alpine, read 2026-12-28. */
  node: 'docker.io/library/node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f',
  /** python:3.13-alpine, read 2026-12-28. */
  python: 'docker.io/library/python@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e',
} as const;

/** pytest 9.2.0 and everything it needs on Linux. Pure Python wheels, so one hash covers every machine. */
export const PYTEST_REQUIREMENTS = `pytest==9.2.0 --hash=sha256:07acdcf88ec174f907dc01af70bf52d49b014bbab03faeeade31c96b18c2e588
iniconfig==2.3.1 --hash=sha256:9121e2c1fdb355232495be3194c8dfe87ccc2d5dee45947b78e68f499790d7a7
packaging==26.4 --hash=sha256:81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2
pluggy==1.7.0 --hash=sha256:7dd7b0d8832ba3cb632c306926ded123429211b83641b35dc5c41ad2d34f9bec
pygments==2.21.1 --hash=sha256:25abec17e464ad42ce80606a0f2f9d9097c59868e168ec41f28620c1d74f15e6
`;

/** What the pinned images and wheels contain. `versions.docker.ts` compares it with them. */
export const VERSIONS = {
  ...{ node: '24.24.0', npm: '11.21.3', python: '3.13.18' },
  pytest: /^pytest==(\S+)/.exec(PYTEST_REQUIREMENTS)![1]!,
};

export const PULL_LIMIT_MS = 10 * 60_000;
const WATCH_MS = 500;
const MB = 1000 * 1000;

const Descriptor = z.looseObject({
  digest: z.string(),
  platform: z.looseObject({ os: z.string(), architecture: z.string() }).optional(),
});
/** The longer answer of Docker, which also names the processor of an image that is made for only one. */
const Verbose = z.looseObject({ Descriptor: Descriptor });
const Manifest = z.looseObject({
  manifests: z.array(Descriptor).optional(),
  layers: z.array(z.looseObject({ size: z.int().min(0) })).optional(),
});

/** Registry and digest are checked again here, whatever the caller already checked. */
export function isPinnedImage(image: string): boolean {
  const [name = '', digest = '', ...more] = image.split('@');
  return (
    more.length === 0 &&
    IMAGE_REGISTRIES.some((registry) => name.startsWith(`${registry}/`)) &&
    /^[a-z0-9][\w./:-]*$/.test(name) &&
    /^sha256:[0-9a-f]{64}$/.test(digest)
  );
}

/** What the registry says before anything is downloaded. Null for whatever it does not say. `problem`: why it did not answer. */
async function askRegistry(
  engine: Engine,
  image: string,
): Promise<{ bytes: number | null; processors: string[] | null; problem: string | null }> {
  let problem: string | null = null;
  const inspect = async <T>(schema: z.ZodType<T>, ...args: string[]): Promise<T | null> => {
    const answer = await ask(engine.file, ['manifest', 'inspect', ...args], engine.env);
    // Whether the longer answer exists says nothing about the size.
    if (answer.code !== 0 && args.length === 1) problem = answer.stderr;
    return answer.code === 0 ? parseJson(schema, answer.stdout.toString('utf8')) : null;
  };
  const read = (reference: string): Promise<z.infer<typeof Manifest> | null> => inspect(Manifest, reference);
  const sizeOf = (manifest: z.infer<typeof Manifest> | null): number | null =>
    manifest?.layers?.reduce((sum, layer) => sum + layer.size, 0) ?? null;
  const top = await read(image);
  if (!top) return { bytes: null, processors: null, problem };
  if (!top.manifests) {
    const only = (await inspect(Verbose, '--verbose', image))?.Descriptor.platform?.architecture;
    return { bytes: sizeOf(top), processors: only ? [only] : null, problem };
  }
  const linux = top.manifests.filter(({ platform }) => platform?.os === 'linux');
  const own = linux.find(({ platform }) => platform?.architecture === engine.processor);
  // Without the tag, which belongs to another digest than the one for this processor.
  const name = image.replace(/(?::[^/@]*)?@.*$/, '');
  const bytes = own ? sizeOf(await read(`${name}@${own.digest}`)) : null;
  return {
    bytes,
    problem,
    processors: [...new Set(linux.map(({ platform }) => platform!.architecture))],
  };
}

const wrongProcessor = (engine: Engine, image: string, processors: string[]): SandboxError =>
  new SandboxError(
    'unsupported_project',
    `this computer has an ${engine.processor} processor, and the image ${image.slice(0, image.indexOf('@'))} is only made for ${processors.join(', ')}`,
  );

/** Some registries allow only so many downloads for each address, which is no fault of the project or the person. */
function whyNot(answer: string): string {
  if (/toomanyrequests|rate limit/i.test(answer))
    return 'the website that it comes from allows no more downloads from your address for now. Try again in a few hours';
  return answer.trim().split('\n').at(-1)?.slice(0, 200) || 'no reason given';
}

export interface PullOptions {
  signal?: AbortSignal | undefined;
  wall_clock_ms?: number;
  on_progress?: ((message: string) => void) | undefined;
  /** Asked above `IMAGE_LIMITS.ask_bytes`. Without it nobody can say yes, so such an image is not downloaded. */
  confirm_download?: ((image: LargeImage) => Promise<boolean>) | undefined;
  /** Told just before an image that is not here is downloaded. */
  before_pull?: ((image: string) => Promise<void>) | undefined;
  /** Only tests change these two. */
  limits?: ImageLimits;
  free_space?: () => Promise<Free[]>;
}

export interface LargeImage {
  name: string;
  /** What has to be downloaded. */
  bytes: number;
  /** What it takes on the disk afterwards, roughly. */
  disk_bytes: number;
}

/** An image that is on this computer and fits its processor. */
export interface ReadyImage {
  reference: string;
  /** Folders for which the engine would make a writable place on the disk of this computer, without any limit. */
  volumes: readonly string[];
}

const ImageDetails = z.looseObject({
  Architecture: z.string(),
  Config: z.looseObject({ Volumes: z.record(z.string(), z.unknown()).nullish() }).nullish(),
});

const isPlainFolder = (path: string): boolean =>
  /^(?:\/[\w.-]+)+\/?$/.test(path) && !path.split('/').includes('..');

export async function ensureImage(
  engine: Engine,
  image: string,
  options: PullOptions = {},
): Promise<ReadyImage> {
  const name = image.slice(0, image.indexOf('@'));
  if (!isPinnedImage(image))
    throw new SandboxError(
      'unsupported_project',
      'the image has no fixed version, or it comes from a website that we do not know',
    );
  const find = async (): Promise<ReadyImage | null> => {
    const details = await inspectImage(engine, image, ImageDetails);
    if (!details) return null;
    if (details.Architecture !== engine.processor)
      throw wrongProcessor(engine, image, [details.Architecture || 'another one']);
    const volumes = Object.keys(details.Config?.Volumes ?? {});
    if (volumes.length > 20 || !volumes.every(isPlainFolder))
      throw new SandboxError('unsupported_project', `the image ${name} asks for unusual volumes`);
    return { reference: image, volumes };
  };
  const present = await find();
  if (present) return present;

  const { bytes, processors, problem } = await askRegistry(engine, image);
  if (processors && !processors.includes(engine.processor)) throw wrongProcessor(engine, image, processors);
  if (bytes === null)
    throw problem !== null
      ? new SandboxError('unavailable', `could not ask for the size of the image ${name}: ${whyNot(problem)}`)
      : new SandboxError(
          'unsupported_project',
          `the website of the image ${name} does not say how large it is`,
        );
  await checkSize(engine, { name, bytes, disk_bytes: diskNeed(bytes) }, options);
  options.on_progress?.(`Downloading the image ${name} (about ${Math.max(1, Math.round(bytes / MB))} MB).`);
  await options.before_pull?.(image);
  await pull(engine, image, options);
  const ready = await find();
  if (!ready) throw new SandboxError('unavailable', `the image ${name} cannot be used after its download`);
  return ready;
}

/** Everything that can say no while nothing has been downloaded yet. */
async function checkSize(engine: Engine, image: LargeImage, options: PullOptions): Promise<void> {
  const limits = options.limits ?? IMAGE_LIMITS;
  const what = `the image ${image.name} is a download of ${inGB(image.bytes)}`;
  if (image.bytes > limits.download_bytes)
    throw new SandboxError(
      'unsupported_project',
      `${what}, and nothing above ${inGB(limits.download_bytes)} is downloaded`,
    );
  const places = await (options.free_space ?? (() => freeSpace(engine)))();
  const free = Math.min(...places.map(({ bytes }) => bytes));
  if (!Number.isFinite(free))
    throw new SandboxError('unavailable', 'the free space on this computer could not be measured');
  if (free < image.disk_bytes + limits.keep_free_bytes)
    throw new SandboxError(
      'unavailable',
      `${what} and takes about ${inGB(image.disk_bytes)} on the disk. ${inGB(free)} are free here, and ${inGB(limits.keep_free_bytes)} have to stay free`,
    );
  if (places.some(({ files }) => files < limits.keep_free_files))
    throw new SandboxError('unavailable', 'the disk of this computer can hold hardly any more files');
  if (image.bytes <= limits.ask_bytes) return;
  const stopped = (): SandboxError => new SandboxError('cancelled', 'cancelled');
  // A person may never answer.
  const yes = options.confirm_download
    ? await untilStopped(options.confirm_download(image), options.signal, stopped)
    : false;
  if (!yes) throw new SandboxError('unavailable', `${what}, and you did not agree to that`);
}

/**
 * Downloads an image and marks it as ours. The registry only names the size of the download, so the disk is watched
 * while the engine unpacks it. An engine that loses its client stops and removes what it had so far.
 */
export async function pull(
  engine: Engine,
  image: string,
  options: Omit<PullOptions, 'confirm_download'> = {},
): Promise<void> {
  const name = image.slice(0, image.indexOf('@'));
  const limits = options.limits ?? IMAGE_LIMITS;
  const measure = options.free_space ?? (() => freeSpace(engine));
  const before = await measure();
  const full = new AbortController();
  const look = async (): Promise<void> => {
    const now = await measure();
    for (const [index, { bytes, files }] of now.entries()) {
      const start = before[index] ?? { bytes, files };
      if (start.bytes - bytes > limits.disk_bytes || bytes < limits.keep_free_bytes)
        full.abort('takes more space on the disk');
      if (start.files - files > limits.disk_files || files < limits.keep_free_files)
        full.abort('has more files');
    }
  };
  const watch = setInterval(() => void look(), WATCH_MS);
  const pulled = await runManaged({
    file: engine.file,
    args: ['pull', '--quiet', image],
    cwd: neutralFolder(),
    env: engine.env,
    timeout_ms: Math.min(PULL_LIMIT_MS, options.wall_clock_ms ?? PULL_LIMIT_MS),
    max_stdout: MB,
    signal: options.signal ? AbortSignal.any([options.signal, full.signal]) : full.signal,
  }).finally(() => clearInterval(watch));
  if (options.signal?.aborted) throw new SandboxError('cancelled', 'cancelled');
  if (pulled.reason === 'cancelled')
    throw new SandboxError(
      'unsupported_project',
      `the image ${name} ${full.signal.reason} than it may, so the download was stopped`,
    );
  if (pulled.reason === 'timeout')
    throw new SandboxError('unavailable', `downloading the image ${name} took too long`);
  if (pulled.code !== 0)
    throw new SandboxError('unavailable', `could not download the image ${name}: ${whyNot(pulled.stderr)}`);
  await markPulled(engine, image);
}
