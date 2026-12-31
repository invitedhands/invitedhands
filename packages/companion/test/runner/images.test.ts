import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { bareEnvironment } from '../../src/platform/index.ts';
import { type Engine, findEngine } from '../../src/sandbox/engine.ts';
import { SandboxError } from '../../src/sandbox/errors.ts';
import type { Free } from '../../src/sandbox/image-limits.ts';
import { IMAGE_LIMITS } from '../../src/sandbox/image-limits.ts';
import { ensureImage, type LargeImage, type PullOptions, pull } from '../../src/sandbox/images.ts';
import { pulledImages, removePulledImage, removePulledImages } from '../../src/sandbox/pulled-images.ts';
import { restoreEnvironment, standIn } from '../system.ts';
import { tempDir } from './helpers.ts';

/** What happens before an image is used. Docker is a small stand-in here, so nothing asks a registry. */

const digest = (digit: string): string => `sha256:${digit.repeat(64)}`;
const IMAGE = `docker.io/library/tools:1@${digest('a')}`;
const layers = [{ size: 40_000_000 }, { size: 2_400_000 }];
const platform = (architecture: string, os = 'linux'): object => ({ os, architecture });
const INDEX = {
  manifests: [
    { digest: digest('b'), platform: platform('amd64') },
    { digest: digest('c'), platform: platform('arm64') },
    { digest: digest('d'), platform: platform('unknown', 'unknown') },
  ],
};

interface Answers {
  /** By the arguments after `docker`. Everything that is not here fails. */
  [call: string]: unknown;
}

const GB = 1000 ** 3;
/** Most tests are not about the disk, and the computer that runs them may have little room. */
const free = (bytes: number, files = Infinity): Free => ({ bytes, files });
const roomy: Pick<PullOptions, 'free_space'> = { free_space: async () => [free(900 * GB)] };

/** What `docker pull` says and how it ends. */
interface Pull {
  says?: string;
  code?: number;
  takes_ms?: number;
}

/** Runs on every system. It reads its answers again at each start, so that a test can change them. */
const STAND_IN = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const at = (name) => join(import.meta.dirname, name);
const call = process.argv.slice(2).join(' ');
appendFileSync(at('calls.txt'), call + '\\n');
const { answers, pull, otherwise } = JSON.parse(readFileSync(at('answers.json'), 'utf8'));
const end = ({ says, code, takes_ms = 0 }) => {
  if (says) console.error(says);
  process.exitCode = code;
  setTimeout(() => undefined, takes_ms);
};
if (call.startsWith('pull')) {
  writeFileSync(at('pulled'), '');
  end({ code: 0, ...pull });
} else if (!(call in answers) || (call.startsWith('image inspect') && !existsSync(at('pulled')))) {
  end({ says: otherwise, code: 1 });
} else {
  const answer = answers[call];
  console.log(typeof answer === 'string' ? answer : JSON.stringify(answer));
}
`;

/** An engine whose program gives these answers. An image is there as soon as it was pulled. */
function engine(
  t: TestContext,
  answers: Answers,
  { pull = {}, otherwise = '' }: { pull?: Pull; otherwise?: string } = {},
): { engine: Engine; calls: () => string[]; answer: (more: Answers) => void } {
  const folder = tempDir(t);
  const log = join(folder, 'calls.txt');
  const answer = (more: Answers): void =>
    writeFileSync(
      join(folder, 'answers.json'),
      JSON.stringify({ answers: { ...answers, ...more }, pull, otherwise }),
    );
  answer({});
  return {
    engine: {
      kind: 'docker',
      session: '0123456789abcdef',
      file: standIn(folder, 'docker', STAND_IN),
      env: bareEnvironment(folder),
      version: '29',
      rootless: false,
      runtime: null,
      strength: 'container',
      kernel: '6',
      processor: 'arm64',
      storage: [],
      notes: [],
    },
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
    answer,
  };
}

const inspect = (image: string): string => `image inspect --format {{json .}} ${image}`;
const details = (more: object = {}): object => ({
  Architecture: 'arm64',
  Config: { Volumes: null },
  ...more,
});
const refusal = (code: SandboxError['code'], message: RegExp) => (error: unknown) =>
  error instanceof SandboxError && error.code === code && message.test(error.message);

test('the size of an image is said before it is downloaded, and the image is asked for by its digest', async (t) => {
  const fake = engine(t, {
    [inspect(IMAGE)]: details({ Config: { Volumes: { '/data': {}, '/var/lib/x': {} } } }),
    [`manifest inspect ${IMAGE}`]: INDEX,
    [`manifest inspect docker.io/library/tools@${digest('c')}`]: { layers },
  });
  const said: string[] = [];
  const ready = await ensureImage(fake.engine, IMAGE, {
    ...roomy,
    on_progress: (message) => said.push(message),
  });
  assert.deepEqual(ready, { reference: IMAGE, volumes: ['/data', '/var/lib/x'] });
  assert.equal(said.length, 1);
  assert.match(said[0]!, /docker\.io\/library\/tools:1 \(about 42 MB\)/);
  assert.ok(fake.calls().includes(`pull --quiet ${IMAGE}`));
  const before = fake.calls().length;
  await ensureImage(fake.engine, IMAGE, {
    ...roomy,
    on_progress: (message) => said.push(message),
  });
  assert.deepEqual([said.length, fake.calls().length], [1, before + 1], 'nobody is asked the second time');
});

/** One image of this size on a registry that names it. */
const sized = (size: number): Answers => ({
  [inspect(IMAGE)]: details(),
  [`manifest inspect ${IMAGE}`]: { layers: [{ size: size - 1 }, { size: 1 }] },
});
const wasPulled = (calls: string[]): boolean => calls.some((call) => call.startsWith('pull'));

test('an image is not downloaded when it is too large or the registry does not say how large it is', async (t) => {
  const huge = engine(t, sized(IMAGE_LIMITS.download_bytes + 1));
  const agree = { ...roomy, confirm_download: async () => true };
  await assert.rejects(
    ensureImage(huge.engine, IMAGE, agree),
    refusal('unsupported_project', /tools:1 is a download of 6\.0 GB, and nothing above 6\.0 GB/),
  );
  const silent = engine(t, { ...sized(1), [`manifest inspect ${IMAGE}`]: { schemaVersion: 2 } });
  await assert.rejects(
    ensureImage(silent.engine, IMAGE, agree),
    refusal('unsupported_project', /website of the image .*tools:1 does not say how large it is/),
  );
  const partly = engine(t, { ...sized(1), [`manifest inspect ${IMAGE}`]: INDEX });
  await assert.rejects(ensureImage(partly.engine, IMAGE, agree), refusal('unavailable', /ask for the size/));
  for (const fake of [huge, silent, partly]) assert.equal(wasPulled(fake.calls()), false);
});

test('a large image is only downloaded after a yes', async (t) => {
  const asked: LargeImage[] = [];
  const answer = (yes: boolean) => async (image: LargeImage) => {
    asked.push(image);
    return yes;
  };
  const size = IMAGE_LIMITS.ask_bytes + 1;
  for (const options of [{}, { confirm_download: answer(false) }]) {
    const fake = engine(t, sized(size));
    await assert.rejects(
      ensureImage(fake.engine, IMAGE, { ...roomy, ...options }),
      refusal('unavailable', /a download of 2\.0 GB, and you did not agree/),
    );
    assert.equal(wasPulled(fake.calls()), false);
  }
  const yes = engine(t, sized(size));
  await ensureImage(yes.engine, IMAGE, { ...roomy, confirm_download: answer(true) });
  assert.equal(wasPulled(yes.calls()), true);
  const image = { name: 'docker.io/library/tools:1', bytes: size, disk_bytes: 4 * size };
  assert.deepEqual(asked, [image, image]);
  await ensureImage(engine(t, sized(size - 1)).engine, IMAGE, { ...roomy, confirm_download: answer(false) });
  assert.equal(asked.length, 2, 'nobody is asked about smaller ones');
});

test('a question that nobody answers ends with the job', async (t) => {
  const fake = engine(t, sized(3 * GB));
  const stop = new AbortController();
  const confirm_download = () => {
    setTimeout(() => stop.abort(), 20);
    return new Promise<boolean>(() => undefined);
  };
  const waiting = ensureImage(fake.engine, IMAGE, { ...roomy, confirm_download, signal: stop.signal });
  await assert.rejects(waiting, refusal('cancelled', /./));
  assert.equal(wasPulled(fake.calls()), false);
});

test('an image is not downloaded when it would leave too little space on the disk', async (t) => {
  const need = 4 * GB + IMAGE_LIMITS.keep_free_bytes;
  const tight = engine(t, sized(GB));
  for (const space of [[free(need - 1)], [free(900 * GB), free(need - 1)]])
    await assert.rejects(
      ensureImage(tight.engine, IMAGE, { free_space: async () => space }),
      refusal('unavailable', /takes about 4\.0 GB on the disk\. 9\.0 GB are free here, and 5\.0 GB have to/),
    );
  await assert.rejects(
    ensureImage(tight.engine, IMAGE, { free_space: async () => [] }),
    refusal('unavailable', /could not be measured/),
  );
  await assert.rejects(
    ensureImage(tight.engine, IMAGE, { free_space: async () => [free(need), free(900 * GB, 99_999)] }),
    refusal('unavailable', /hardly any more files/),
  );
  assert.equal(wasPulled(tight.calls()), false);
  await ensureImage(tight.engine, IMAGE, { free_space: async () => [free(need, 100_000)] });
  assert.equal(wasPulled(tight.calls()), true);
});

test('a download that unpacks to more than it may is stopped, and then it is not ours', async (t) => {
  const limits = { ...IMAGE_LIMITS, disk_bytes: 10 * GB };
  const cases: [start: Free, end: Free, why: RegExp][] = [
    [free(900 * GB), free(889 * GB), /takes more space on the disk than it may/],
    [free(12 * GB), free(4 * GB), /takes more space on the disk than it may/],
    [free(900 * GB, 9_000_000), free(899 * GB, 7_999_999), /has more files than it may/],
    [free(900 * GB, 200_000), free(899 * GB, 99_999), /has more files than it may/],
  ];
  for (const [start, end, why] of cases) {
    const fake = engine(t, sized(1000), { pull: { takes_ms: 20_000 } });
    let left = start;
    const slow = pull(fake.engine, IMAGE, {
      limits,
      free_space: async () => {
        const now = left;
        left = end;
        return [now];
      },
    });
    await assert.rejects(slow, refusal('unsupported_project', why));
    assert.ok(!fake.calls().some((call) => call.startsWith('image tag')));
  }
});

test('only images with our mark are listed, whatever else is on the computer', async (t) => {
  const mark = `localhost/invitedhands/pulled/docker.io/library/tools:sha256-${'a'.repeat(64)}`;
  const list = 'image ls --format {{.Repository}}:{{.Tag}}';
  const fake = engine(t, { [inspect(mark)]: details({ Size: 77 }), [inspect('postgres:17')]: details() });
  await pull(fake.engine, IMAGE, roomy);
  assert.ok(fake.calls().includes(`image tag ${IMAGE} ${mark}`));
  const others = ['postgres:17', '<none>:<none>', `pulled/x:sha256-${'a'.repeat(64)}`, `${mark}0`];
  fake.answer({ [list]: [...others, mark].join('\n') });
  assert.deepEqual(await pulledImages(fake.engine), [
    { image: `docker.io/library/tools@${digest('a')}`, bytes: 77 },
  ]);
  await removePulledImages(fake.engine);
  const removed = fake.calls().filter((call) => / rm /.test(call));
  assert.deepEqual(removed, [`image rm ${mark}`, `image rm docker.io/library/tools@${digest('a')}`]);
});

test('an image named with a tag is removed, although the engine lists its digest without it', async (t) => {
  const image = `docker.io/library/node:24@${digest('a')}`;
  const mark = `localhost/invitedhands/pulled/docker.io/library/node:sha256-${'a'.repeat(64)}`;
  const fake = engine(t, {
    [inspect(mark)]: details({
      RepoTags: [mark],
      RepoDigests: [
        `node@${digest('a')}`,
        `localhost/invitedhands/pulled/docker.io/library/node@${digest('a')}`,
      ],
    }),
  });
  await removePulledImage(fake.engine, image);
  assert.ok(fake.calls().includes(`image rm ${image}`));
});

test('an image for another processor is refused before anything is downloaded', async (t) => {
  const verbose = `manifest inspect --verbose ${IMAGE}`;
  for (const answers of [
    { [`manifest inspect ${IMAGE}`]: { manifests: [INDEX.manifests[0], INDEX.manifests[2]] } },
    { [`manifest inspect ${IMAGE}`]: { layers }, [verbose]: { Descriptor: INDEX.manifests[0] } },
  ]) {
    const fake = engine(t, answers);
    await assert.rejects(
      ensureImage(fake.engine, IMAGE, roomy),
      refusal('unsupported_project', /has an arm64 processor.*tools:1 is only made for amd64$/),
    );
    assert.ok(!fake.calls().some((call) => call.startsWith('pull')));
  }
  // Not every registry says it, so what arrived is looked at again.
  const late = engine(t, { ...sized(1000), [inspect(IMAGE)]: details({ Architecture: 'amd64' }) });
  await assert.rejects(
    ensureImage(late.engine, IMAGE, roomy),
    refusal('unsupported_project', /only made for amd64/),
  );
});

test('an image without a fixed version is refused before anybody asks for it', async (t) => {
  for (const image of [
    'docker.io/library/tools:1',
    IMAGE.slice(0, -1),
    IMAGE.replace('docker.io', 'evil.example'),
  ]) {
    const fake = engine(t, {});
    await assert.rejects(
      ensureImage(fake.engine, image, roomy),
      refusal('unsupported_project', /no fixed version/),
    );
    assert.deepEqual(fake.calls(), [], image);
  }
});

test('Podman that runs as root is not taken for one without root', async (t) => {
  restoreEnvironment((restore) => t.after(restore));
  for (const rootless of [true, false]) {
    const folder = tempDir(t);
    const info = { host: { kernel: '6', arch: 'amd64', security: { rootless } }, version: { Version: '5' } };
    standIn(folder, 'podman', `console.log(${JSON.stringify(JSON.stringify(info))});`);
    process.env.PATH = folder;
    const { engine: found } = await findEngine(tempDir(t));
    assert.equal(found?.kind, 'podman');
    assert.equal(found.rootless, rootless);
    assert.equal(found.strength, rootless ? 'rootless_container' : 'container');
  }
});

test('a refused download says why, and a used up allowance is nobody\u2019s fault', async (t) => {
  const pulled = (says: string) => engine(t, sized(1000), { pull: { says, code: 1 } }).engine;
  const limit = 'toomanyrequests: You have reached your unauthenticated pull rate limit.';
  await assert.rejects(
    ensureImage(pulled(limit), IMAGE, roomy),
    refusal('unavailable', /could not download.* allows no more downloads from your address for now/),
  );
  await assert.rejects(
    ensureImage(pulled('manifest unknown'), IMAGE, roomy),
    refusal('unavailable', /tools:1: manifest unknown$/),
  );
  const { engine: early } = engine(t, {}, { otherwise: limit });
  await assert.rejects(
    ensureImage(early, IMAGE, roomy),
    refusal('unavailable', /ask for the size.* allows no more downloads from your address for now/),
  );
});

test('an image cannot smuggle options into the command line through the folders it declares', async (t) => {
  for (const folder of ['/a:exec', '/a,b', 'relative', '/a/../b', '/a b', '']) {
    const { engine: odd } = engine(t, {
      ...sized(1000),
      [inspect(IMAGE)]: details({ Config: { Volumes: { [folder]: {} } } }),
    });
    await assert.rejects(
      ensureImage(odd, IMAGE, roomy),
      refusal('unsupported_project', /unusual volumes/),
      JSON.stringify(folder),
    );
  }
});
