import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scrypt } from 'node:crypto';
import { type DeviceKey, fromBase64, importKey, toBase64 } from '@invitedhands/protocol/basics';
import { WORDS } from './words.ts';

/** The two keys of whoever publishes: one in a locked file, and one as text for paper. */

/** What stands before the 32 secret bytes in the usual form of such a key (PKCS #8). */
const HEAD = Buffer.from('302e020100300506032b657004220420', 'hex');

/** A key out of its 32 secret bytes. The same bytes always give the same key. */
export async function keyFrom(seed: Uint8Array): Promise<DeviceKey> {
  const pkcs8 = Buffer.concat([HEAD, seed]);
  const usual = { name: 'Ed25519' };
  const whole = await crypto.subtle.importKey('pkcs8', pkcs8, usual, true, ['sign']);
  const { x } = await crypto.subtle.exportKey('jwk', whole);
  const publicKey = toBase64(Buffer.from(x!, 'base64url'));
  return importKey({ publicKey, privateKey: toBase64(pkcs8) });
}

export const newSeed = (): Uint8Array => randomBytes(32);

// ---------------------------------------------------------------- the locked file

/** One guess takes about a second and 256 MB, so that a thief with the file gets nowhere by guessing. */
const WORK = 18;
/** Not in one piece, so that the terminal goes on hiding what is typed meanwhile. */
const lockWith = (words: string, salt: Uint8Array, work: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const cost = { N: 2 ** work, r: 8, p: 1, maxmem: 2 ** 30 };
    scrypt(asTyped(words), salt, 32, cost, (error, key) => (error ? reject(error) : resolve(key)));
  });

/** Upper case and more than one space change nothing. */
export const asTyped = (words: string): string =>
  words.normalize('NFKC').trim().toLowerCase().split(/\s+/).join(' ');

/** Worth 50 bits. With a second for each guess, that is more than anybody can try. A person would pick worse ones. */
export const newPassphrase = (): string =>
  Array.from({ length: 5 }, () => WORDS[randomInt(WORDS.length)]!).join(' ');

export interface LockedKey {
  form: 1;
  /** How much work one guess is. It stands here, so that a later version can ask for more. */
  work: number;
  public_key: string;
  salt: string;
  iv: string;
  tag: string;
  secret: string;
}

export async function lockKey(seed: Uint8Array, passphrase: string, work = WORK): Promise<LockedKey> {
  const { publicKey } = await keyFrom(seed);
  const [salt, iv] = [randomBytes(16), randomBytes(12)];
  const cipher = createCipheriv('aes-256-gcm', await lockWith(passphrase, salt, work), iv);
  cipher.setAAD(Buffer.from(publicKey));
  const secret = Buffer.concat([cipher.update(seed), cipher.final()]);
  return {
    ...{ form: 1, work, public_key: publicKey, salt: toBase64(salt), iv: toBase64(iv) },
    ...{ tag: toBase64(cipher.getAuthTag()), secret: toBase64(secret) },
  };
}

/** Null when the passphrase is wrong or the file was changed. */
export async function openKey(locked: LockedKey, passphrase: string): Promise<DeviceKey | null> {
  try {
    const [salt, iv, tag, secret] = [locked.salt, locked.iv, locked.tag, locked.secret].map(fromBase64);
    const cipher = createDecipheriv('aes-256-gcm', await lockWith(passphrase, salt!, locked.work), iv!, {
      authTagLength: 16,
    });
    cipher.setAAD(Buffer.from(locked.public_key)).setAuthTag(tag!);
    const key = await keyFrom(Buffer.concat([cipher.update(secret!), cipher.final()]));
    return key.publicKey === locked.public_key ? key : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the paper

/** Without I, L, O and U, which are easy to misread. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PER_LINE = 16;

const checkLetters = (line: string, at: number): string => {
  const sum = createHash('sha256').update(`${at} ${line}`).digest();
  return LETTERS[sum[0]! % 32]! + LETTERS[sum[1]! % 32]!;
};

/** Four lines. Each ends with two letters that show a mistake in it. */
export function toPaper(seed: Uint8Array): string[] {
  let bits = [...seed].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  bits = bits.padEnd(Math.ceil(bits.length / 5) * 5, '0');
  const all = bits
    .match(/.{5}/g)!
    .map((five) => LETTERS[Number.parseInt(five, 2)])
    .join('');
  return all
    .match(new RegExp(`.{1,${PER_LINE}}`, 'g'))!
    .map((line, at) => `${line.match(/.{1,4}/g)!.join(' ')}  ${checkLetters(line, at)}`);
}

const clean = (text: string): string =>
  text.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[\s-]/g, '');

/** Whether this line was typed in as it stands on the paper. `at` counts from 0. */
export function lineIsRight(typed: string, at: number): boolean {
  const all = clean(typed);
  const line = all.slice(0, -2);
  return (
    line.length === (at === 3 ? 52 - 3 * PER_LINE : PER_LINE) && checkLetters(line, at) === all.slice(-2)
  );
}

export const PAPER_LINES = 4;

/** Null when a line is wrong. */
export function fromPaper(lines: readonly string[]): Uint8Array | null {
  if (lines.length !== PAPER_LINES || !lines.every(lineIsRight)) return null;
  const bits = [...lines.map((line) => clean(line).slice(0, -2)).join('')]
    .map((letter) => LETTERS.indexOf(letter).toString(2).padStart(5, '0'))
    .join('');
  return Uint8Array.from(bits.slice(0, 256).match(/.{8}/g)!, (byte) => Number.parseInt(byte, 2));
}
