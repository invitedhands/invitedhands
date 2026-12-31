import { IMAGE_REGISTRIES, sha256 } from '@invitedhands/protocol';
import { z } from 'zod';
import { boundedFetch, HttpProblem, parseJson } from '../http.ts';
import type { ResolvedImage } from './types.ts';

/**
 * Looks up which exact image a name such as `golang:1.25` means today. Anonymous, two requests at most, and only to the
 * fixed addresses below: an address from an image name or from an answer is never followed.
 */

type Registry = (typeof IMAGE_REGISTRIES)[number];

interface Access {
  api: string;
  /** Hands out an anonymous token. Null where none is needed. */
  token: string | null;
  service: string;
}
const ACCESS: Record<Registry, Access> = {
  'docker.io': {
    api: 'https://registry-1.docker.io',
    token: 'https://auth.docker.io/token',
    service: 'registry.docker.io',
  },
  'ghcr.io': { api: 'https://ghcr.io', token: 'https://ghcr.io/token', service: 'ghcr.io' },
  'quay.io': { api: 'https://quay.io', token: 'https://quay.io/v2/auth', service: 'quay.io' },
  'gcr.io': { api: 'https://gcr.io', token: 'https://gcr.io/v2/token', service: 'gcr.io' },
  'mcr.microsoft.com': { api: 'https://mcr.microsoft.com', token: null, service: '' },
  'public.ecr.aws': {
    api: 'https://public.ecr.aws',
    token: 'https://public.ecr.aws/token/',
    service: 'public.ecr.aws',
  },
  'registry.gitlab.com': {
    api: 'https://registry.gitlab.com',
    token: 'https://gitlab.com/jwt/auth',
    service: 'container_registry',
  },
};

const LIMITS = { timeoutMs: 15_000, maxBytes: 1024 * 1024 };
const LISTS = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
];
const SINGLE = [
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
];
const COMMON = ['linux/amd64', 'linux/arm64'];

const REPOSITORY = /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*){0,5}$/;
const TAG = /^\w[\w.-]{0,127}$/;

type ImageName =
  | {
      ok: true;
      registry: Registry;
      repository: string;
      tag: string;
      /** The full name without a digest, such as `docker.io/library/golang:1.25`. */
      name: string;
    }
  | { ok: false; problem: string };

/** Reads a name the way Docker does. A digest is left out, because a program looks it up. */
export function imageName(text: string): ImageName {
  const no = (problem: string): ImageName => ({ ok: false, problem });
  const [name, ...digests] = text.trim().split('@');
  if (!name || digests.length > 1) return no('this is not the name of an image');
  const slash = name.indexOf('/');
  const first = slash < 0 ? '' : name.slice(0, slash);
  const named = /[.:]/.test(first) || first === 'localhost';
  const host = named ? first.replace(/^(?:index|registry-1)\.docker\.io$/, 'docker.io') : 'docker.io';
  const registry = IMAGE_REGISTRIES.find((known) => known === host);
  if (!registry) return no(`images can only come from ${IMAGE_REGISTRIES.join(', ')}`);
  const rest = named ? name.slice(slash + 1) : name;
  const colon = rest.lastIndexOf(':');
  let repository = colon < 0 ? rest : rest.slice(0, colon);
  const tag = colon < 0 ? '' : rest.slice(colon + 1);
  if (registry === 'docker.io' && !repository.includes('/')) repository = `library/${repository}`;
  if (!REPOSITORY.test(repository)) return no('this is not the name of an image');
  if (tag === '') return no(`it needs a version, such as ${repository.split('/').at(-1)}:1`);
  if (!TAG.test(tag)) return no('this is not a version of an image');
  return { ok: true, registry, repository, tag, name: `${registry}/${repository}:${tag}` };
}

const TokenSchema = z
  .looseObject({ token: z.string().max(20_000).optional(), access_token: z.string().max(20_000).optional() })
  .transform(({ token, access_token }) => token ?? access_token ?? '')
  .refine((token) => /^[\x21-\x7e]+$/.test(token));
const ListSchema = z.looseObject({
  manifests: z
    .array(
      z.looseObject({
        platform: z
          .looseObject({
            os: z.string().max(40),
            architecture: z.string().max(40),
            variant: z.string().max(40).optional(),
          })
          .optional(),
      }),
    )
    .min(1)
    .max(200),
});

export async function resolveImage(text: string, fetcher: typeof fetch): Promise<ResolvedImage> {
  const image = imageName(text);
  if (!image.ok) return { ok: false, problem: `"${text.slice(0, 100)}": ${image.problem}.` };
  const { registry, repository, tag, name } = image;
  const access = ACCESS[registry];
  try {
    const headers: Record<string, string> = { accept: [...LISTS, ...SINGLE].join(', ') };
    if (access.token)
      headers.authorization = `Bearer ${await anonymousToken(access.token, access.service, repository, fetcher)}`;
    const url = new URL(`/v2/${repository}/manifests/${tag}`, access.api);
    const answer = await boundedFetch(fetcher, url, { method: 'GET', headers }, LIMITS);
    if (answer.status === 404 || answer.status === 401 || answer.status === 403)
      return { ok: false, problem: `${registry} has no public image ${name}.` };
    if (answer.status === 429)
      return { ok: false, problem: `${registry} asks to wait. Try again in a few hours.` };
    if (answer.status !== 200)
      return { ok: false, problem: `${registry} answered ${answer.status}. Try again later.` };
    // Computed here, so that the digest stands for exactly what was read. The header must agree.
    const digest = await sha256(answer.text);
    const claimed = answer.headers.get('docker-content-digest');
    if (claimed !== null && claimed !== digest)
      return { ok: false, problem: `${registry} sent an answer that does not fit its digest.` };
    return { ok: true, image: `${name}@${digest}`, ...coverage(parseJson(answer.text)) };
  } catch (error) {
    if (error instanceof HttpProblem)
      return { ok: false, problem: `${registry} could not be asked: ${error.message}.` };
    throw error;
  }
}

async function anonymousToken(
  address: string,
  service: string,
  repository: string,
  fetcher: typeof fetch,
): Promise<string> {
  const url = new URL(address);
  url.searchParams.set('service', service);
  url.searchParams.set('scope', `repository:${repository}:pull`);
  const answer = await boundedFetch(
    fetcher,
    url,
    { method: 'GET', headers: { accept: 'application/json' } },
    LIMITS,
  );
  const token = answer.status === 200 ? TokenSchema.safeParse(parseJson(answer.text)) : null;
  if (!token?.success) throw new HttpProblem('unreachable', 'it gave no anonymous access');
  return token.data;
}

function coverage(manifest: unknown): { platforms: string[]; notes: string[] } {
  const list = ListSchema.safeParse(manifest);
  if (!list.success)
    return {
      platforms: [],
      notes: ['This image exists for one processor type only, so volunteers with another one cannot use it.'],
    };
  const platforms = list.data.manifests.flatMap(({ platform }) =>
    // Entries for "unknown" describe how the image was built.
    platform && platform.os === 'linux' && /^[a-z0-9]+$/.test(platform.architecture)
      ? [
          [
            platform.os,
            platform.architecture,
            ...(platform.variant && /^[a-z0-9.]+$/.test(platform.variant) && platform.architecture !== 'arm64'
              ? [platform.variant]
              : []),
          ].join('/'),
        ]
      : [],
  );
  const distinct = [...new Set(platforms)].sort();
  const missing = COMMON.filter((platform) => !distinct.includes(platform));
  return {
    platforms: distinct,
    notes:
      missing.length > 0
        ? [`This image does not cover ${missing.join(' and ')}, which many volunteers have.`]
        : [],
  };
}
