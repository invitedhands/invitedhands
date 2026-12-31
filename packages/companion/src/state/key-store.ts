import { DeviceIdSchema, type DeviceKey, generateKey, importKey, OwnerSchema } from '@invitedhands/protocol';
import { z } from 'zod';
import {
  checkPrivateFile,
  ensurePrivateDir,
  exposedBits,
  readPrivate,
  removePrivate,
  StateError,
  writePrivate,
} from './files.ts';
import { withLock } from './lock.ts';
import type { StatePaths } from './paths.ts';

/**
 * This device's identity for one board. The private key never leaves this file except to sign. What an older version kept
 * next to it is passed over.
 */
const KeyFileSchema = z.object({
  version: z.literal(1),
  board: z.string().max(300),
  device_id: DeviceIdSchema,
  public_key: z.string().length(44),
  private_key: z.string().max(200),
  created_at: z.int(),
  /** Null until the board accepted the enrolment. */
  enrolled: z
    .strictObject({
      login: OwnerSchema,
      standing: z.enum(['verified', 'simulated']),
      at: z.int(),
      /** Remembered at enrolment, so that a later swap of the board's signing key is noticed. */
      board_key: z.string().max(100),
      /** The number of the account at GitHub. Every result names it, so nobody can put it under another account. */
      account: z.int().positive().optional(),
    })
    .nullable(),
  /**
   * Set as soon as somebody was asked whether `gh` may create the gist, so that nobody is asked twice for one key, and no
   * second gist is made. The address is there when it worked.
   */
  by_gh: z
    .strictObject({ login: OwnerSchema, gist: z.string().max(40).nullable() })
    .nullable()
    .default(null),
});
type KeyFile = z.infer<typeof KeyFileSchema>;

export type Enrolment = NonNullable<KeyFile['enrolled']>;

/** Connected before results named an account. Nobody could check any more whose work it is. */
export const namesNoAccount = ({ standing, account }: Enrolment): boolean =>
  standing === 'verified' && account === undefined;
export const NO_ACCOUNT =
  'An older version of this program connected this computer, and its work would not count any more.';
export interface Identity {
  key: DeviceKey;
  board: string;
  enrolled: Enrolment | null;
  by_gh: KeyFile['by_gh'];
}

export class KeyStore {
  readonly #paths: StatePaths;
  readonly #now: () => number;

  constructor(paths: StatePaths, now: () => number) {
    this.#paths = paths;
    this.#now = now;
  }

  #read(): KeyFile | null {
    const stats = checkPrivateFile(this.#paths.key);
    if (!stats) return null;
    if (exposedBits(stats) !== 0) {
      throw new StateError(
        `${this.#paths.key} can be read by other users. If nobody else uses this computer, run: chmod 600 "${this.#paths.key}". Otherwise run "disconnect" afterwards and connect again.`,
      );
    }
    const text = readPrivate(this.#paths.key);
    if (text === null) return null;
    try {
      return KeyFileSchema.parse(JSON.parse(text));
    } catch {
      // The content is secret, so the message says nothing about it.
      throw new StateError(`${this.#paths.key} is damaged. Move it away and connect this computer again.`);
    }
  }

  async load(): Promise<Identity | null> {
    const file = this.#read();
    if (!file) return null;
    const key = await importKey({ publicKey: file.public_key, privateKey: file.private_key });
    if (key.deviceId !== file.device_id) throw new StateError(`${this.#paths.key} is inconsistent.`);
    return { key, board: file.board, enrolled: file.enrolled, by_gh: file.by_gh };
  }

  /** One key per board, so that two boards cannot link the same device. */
  async create(board: string): Promise<Identity> {
    const { key, exported } = await generateKey();
    ensurePrivateDir(this.#paths.configDir);
    withLock(this.#paths.stateLock, () => {
      if (this.#read()?.enrolled) throw new StateError('This computer is already connected.');
      this.#write({
        version: 1,
        board,
        device_id: key.deviceId,
        public_key: exported.publicKey,
        private_key: exported.privateKey,
        created_at: this.#now(),
        enrolled: null,
        by_gh: null,
      });
    });
    return { key, board, enrolled: null, by_gh: null };
  }

  #change(change: Partial<KeyFile>): void {
    withLock(this.#paths.stateLock, () => {
      const file = this.#read();
      if (!file) throw new StateError('The key of this computer disappeared while it was connecting.');
      this.#write({ ...file, ...change });
    });
  }

  markEnrolled(enrolled: Enrolment): void {
    this.#change({ enrolled });
  }

  /** The key and its gist can prove the account once more. */
  markForgotten(): void {
    this.#change({ enrolled: null });
  }

  /** Before the question. False when somebody was asked already, for example a moment ago in a second window. */
  mayAskGh(login: string): boolean {
    return withLock(this.#paths.stateLock, () => {
      const file = this.#read();
      if (!file || file.by_gh) return false;
      this.#write({ ...file, by_gh: { login, gist: null } });
      return true;
    });
  }

  madeByGh(login: string, gist: string): void {
    this.#change({ by_gh: { login, gist } });
  }

  #write(file: KeyFile): void {
    writePrivate(this.#paths.key, `${JSON.stringify(KeyFileSchema.parse(file), null, 2)}\n`);
  }

  delete(): boolean {
    return withLock(this.#paths.stateLock, () => removePrivate(this.#paths.key));
  }
}
