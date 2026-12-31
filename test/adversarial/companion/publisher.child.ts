import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { keyFrom, lockKey, newSeed } from '../../../tools/publisher/keys.ts';
import { publisher } from '../../../tools/publisher/main.ts';
import { terminal } from '../../../tools/publisher/talk.ts';

/** For `publisher.test.ts`: the real command in a real terminal, with a key that is made here and thrown away. */

const [folder = '', words = ''] = [process.argv[2], process.env.WORDS];
const [seed, paper] = [newSeed(), await keyFrom(newSeed())];
const key = path.join(folder, 'key.json');
mkdirSync(folder, { recursive: true });
writeFileSync(key, JSON.stringify(await lockKey(seed, words, 17)), { mode: 0o600 });
const never = async (): Promise<never> => {
  throw new Error('not needed for this');
};
process.exitCode = await publisher(
  { command: 'end', rest: ['1.4.0'], values: { key } },
  {
    ...{ talk: terminal, root: folder, newest: never, sourceAt: never, fetch: never },
    keys: { daily: (await keyFrom(seed)).publicKey, paper: paper.publicKey },
  },
);
