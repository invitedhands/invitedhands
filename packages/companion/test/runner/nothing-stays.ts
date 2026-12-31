import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { IMAGES } from '../../src/sandbox/index.ts';
import { sourceArchive } from '../../src/sandbox/tar.ts';
import { ALPINE, docker } from './docker-helpers.ts';
import type { WholeJob } from './fakes/whole-job.ts';
import { memory, sharedRepo, tempDir } from './helpers.ts';
import { type Layer, serveImage, sha256 } from './registry.ts';

/**
 * Compares this computer before and after a whole job, for `leftovers.docker.ts` and `cut-off.docker.ts`. Every job
 * has an image that nobody else has, and folders of its own for its state, its home and its temporary files.
 */

const HUB = 'docker.io/invitedhands-test/';

/**
 * Only images from well-known registries are accepted, and this test must not ask one. So this passes everything on
 * to the real Docker, with the address of our own registry instead. A shell, because it starts for every question.
 */
const passOn = (own: string): string => `#!/bin/sh
real='${execFileSync('which', ['docker']).toString().trim()}'
for arg; do
  shift
  case "$arg" in ${HUB}*) arg="${own}\${arg#${HUB}}" ;; esac
  set -- "$@" "$arg"
done
case "$1" in
  manifest) shift 2; exec "$real" manifest inspect --insecure "$@" ;;
  image) answer=$("$real" "$@"); code=$?; printf '%s\\n' "$answer" | sed 's#${own}#${HUB}#g'; exit $code ;;
  *) exec "$real" "$@" ;;
esac
`;

let shell: Buffer | null = null;

/** The files of alpine, because every image here needs a shell. */
function shellFiles(t: TestContext): Buffer {
  const folder = tempDir(t);
  const file = join(folder, 'image.tar');
  docker('save', '--output', file, ALPINE);
  execFileSync('tar', ['-xf', file, '-C', folder]);
  const [{ Layers }] = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
  const layer = readFileSync(join(folder, Layers[0]));
  return layer[0] === 0x1f && layer[1] === 0x8b ? gunzipSync(layer) : layer;
}

/** With one file that makes this layer new to Docker, which would not download it again otherwise. */
async function newLayer(t: TestContext): Promise<Layer> {
  shell ??= shellFiles(t);
  const parts: Uint8Array[] = [];
  const made = memory({ 'made.txt': randomBytes(16).toString('hex') });
  for await (const part of sourceArchive(made, { end: false })) parts.push(part);
  const plain = Buffer.concat([...parts, shell]);
  return { packed: gzipSync(plain, { level: 1 }), unpacked: sha256(plain) };
}

const rows = (text: string): Record<string, string>[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** Docker measures all images for this, and fails when another test removes one at that moment. */
function buildCache(tries = 5): object[] {
  try {
    return JSON.parse(docker('system', 'df', '--verbose', '--format=json')).BuildCache ?? [];
  } catch (error) {
    if (tries <= 1 || !/does not exist|NotFound/.test(String(error))) throw error;
    return buildCache(tries - 1);
  }
}

/** Everything that Docker has, without what other tests make and remove at the same time. */
function snapshot(): object {
  const all = rows(docker('image', 'ls', '--all', '--no-trunc', '--digests', '--format=json'));
  const of_tests = new Set(
    all.filter(({ Repository }) => /(?:^|\/)invitedhands-test[-/]/.test(`${Repository}`)).map(({ ID }) => ID),
  );
  const names = (...args: string[]): string[] =>
    docker(...args)
      .split('\n')
      .filter((name) => name !== '' && !name.startsWith('invitedhands-'))
      .sort();
  return {
    images: all
      .filter(({ ID }) => !of_tests.has(ID))
      .map(({ Repository, Tag, ID, Size }) => `${Repository}:${Tag} ${ID} ${Size}`)
      .sort(),
    containers: names('ps', '--all', '--format={{.Names}}'),
    networks: names('network', 'ls', '--format={{.Name}}'),
    volumes: names('volume', 'ls', '--quiet'),
    build_cache: buildCache(),
  };
}

interface Line {
  progress?: string;
  result?: string;
  reason?: string;
  said?: string[];
  /** What is on this computer while the assistant works, after the first test. */
  during?: { image: boolean; copy: boolean };
}

export interface Trial {
  start(value: string, only_tidy_up?: boolean): Running;
  /** What is here because of this job, by kind. */
  left(): { images: number; containers: number; networks: number; files: string[] };
  /** Fails unless this computer is as it was before the job. */
  assertNothingStays(): void;
}

export interface Running {
  child: ChildProcess;
  lines: Line[];
  /** Resolves with the first line for which this is true. */
  until(found: (line: Line) => boolean): Promise<Line>;
  ended: Promise<void>;
}

const files = (folder: string): string[] => readdirSync(folder, { recursive: true }).map(String).sort();

export async function trial(t: TestContext, ready?: Promise<void>): Promise<Trial> {
  // First, because the folders that it needs are removed in the same order.
  let clean = async (): Promise<void> => undefined;
  t.after(() => clean());
  for (const image of [ALPINE, IMAGES.node])
    if (docker('image', 'ls', '--quiet', image) === '') docker('pull', '--quiet', image);
  const { image, host } = await serveImage(t, await newLayer(t), ready);
  const repository = image.slice(host.length, image.indexOf('@'));
  const [folder, bin] = [tempDir(t), tempDir(t)];
  const [state_dir, home, temp] = ['state', 'home', 'temp'].map((name) => join(folder, name)) as [
    string,
    string,
    string,
  ];
  for (const path of [home, temp]) mkdirSync(path);
  writeFileSync(join(bin, 'docker'), passOn(`${host}/invitedhands-test/`), { mode: 0o755 });
  const repo = sharedRepo({ 'src/value.txt': 'good\n', 'README.md': '# Demo\n' });
  const before = snapshot();
  const sessions = new Set<string>();
  const children: ChildProcess[] = [];

  const left: Trial['left'] = () => {
    const traces = join(state_dir, 'leftovers');
    for (const name of existsSync(traces) ? readdirSync(traces) : []) sessions.add(name.slice(0, 16));
    const mine = (names: string): number =>
      names.split('\n').filter((name) => [...sessions].some((session) => name.includes(session))).length;
    return {
      images: docker('image', 'ls', '--all', '--digests', '--format={{.Repository}}')
        .split('\n')
        .filter((name) => name.endsWith(repository)).length,
      containers: mine(docker('ps', '--all', '--format={{.Names}}')),
      networks: mine(docker('network', 'ls', '--format={{.Name}}')),
      files: files(folder).filter((name) => !['state', 'home', 'temp'].includes(name)),
    };
  };
  const start: Trial['start'] = (value, only_tidy_up = false) => {
    const job: WholeJob = {
      state_dir,
      repo: { url: repo.url, commit: repo.commit },
      image: image.replace(`${host}/invitedhands-test/`, HUB),
      value,
      only_tidy_up,
    };
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, 'fakes/whole-job.ts'), JSON.stringify(job)],
      {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: temp },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    children.push(child);
    const lines: Line[] = [];
    const waiting = new Set<() => void>();
    const tell = (): void => {
      for (const look of [...waiting]) look();
    };
    let over = false;
    const ended = new Promise<void>((resolve) => {
      createInterface({ input: child.stdout! })
        .on('line', (line) => {
          lines.push(JSON.parse(line));
          tell();
        })
        .on('close', () => {
          over = true;
          tell();
          resolve();
        });
    });
    const until: Running['until'] = (found) =>
      new Promise((resolve, reject) => {
        const look = (): void => {
          const line = lines.find(found);
          if (!line && !over) return;
          waiting.delete(look);
          if (line) resolve(line);
          else reject(new Error(`it ended without that: ${JSON.stringify(lines)}`));
        };
        waiting.add(look);
        look();
      });
    return { child, lines, until, ended };
  };
  // After a test that failed. The others leave nothing.
  clean = async () => {
    for (const child of children) child.kill('SIGKILL');
    const { images, containers, networks } = left();
    if (images + containers + networks > 0) await start('', true).ended;
  };
  return {
    start,
    left,
    assertNothingStays: () => {
      const { files: own, ...others } = left();
      assert.deepEqual(others, { images: 0, containers: 0, networks: 0 });
      assert.deepEqual(
        own.filter((name) => !/^state\/job-logs(?:\/job-[^/]+\.log)?$/.test(name)),
        ['state/leftovers'],
        'only the log of the job, for its owner',
      );
      assert.deepEqual(snapshot(), before);
    },
  };
}
