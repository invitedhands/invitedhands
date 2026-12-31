import { readdirSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT } from '@invitedhands/protocol';
import { type Config, ConfigSchema } from '../config.ts';
import { ensurePrivateDir, readPrivate, removePrivate, StateError, writePrivate } from './files.ts';
import { withLock } from './lock.ts';
import type { StatePaths } from './paths.ts';

const CONFIG_VERSION = 1;
const KEPT_BACKUPS = 10;
export const BACKUP_NAME = /^config-\d{8}T\d{9}Z(?:-\d+)?\.json$/;

/** Not those of a newer version, which are fine and need a newer program. */
class BrokenSettings extends StateError {}

/** `migrations[n]` turns version n into version n + 1. Version 1 is the first, so there are none yet. */
type Migrations = Record<number, (old: Record<string, unknown>) => Record<string, unknown>>;

function versionOf(data: unknown): number | null {
  if (typeof data !== 'object' || data === null || !('version' in data)) return null;
  return typeof data.version === 'number' && Number.isInteger(data.version) ? data.version : null;
}

export class ConfigStore {
  readonly #paths: StatePaths;
  readonly #now: () => number;
  readonly #migrations: Migrations;
  readonly #current: number;

  constructor(paths: StatePaths, now: () => number, migrations: Migrations = {}, current = CONFIG_VERSION) {
    this.#paths = paths;
    this.#now = now;
    this.#migrations = migrations;
    this.#current = current;
  }

  /** Null before onboarding. Migrates an older file first; a failed migration leaves the old file in place. */
  load(): Config | null {
    const text = readPrivate(this.#paths.config);
    if (text === null) return null;
    const data = this.#parse(text);
    const version = versionOf(data);
    if (version === null) throw this.#broken('it has no version number');
    if (version > this.#current) {
      throw new StateError(
        `${this.#paths.config} was written by a newer version (format ${version}). Update this program; the file was not changed.`,
      );
    }
    if (version < this.#current) return withLock(this.#paths.stateLock, () => this.#migrate());
    return this.#validate(data);
  }

  #parse(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      throw this.#broken('it is not valid JSON');
    }
  }

  #validate(data: unknown): Config {
    const parsed = ConfigSchema.safeParse(data);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0]!;
    throw this.#broken(`${issue.path.join('.') || 'file'}: ${issue.message}`);
  }

  #broken(why: string): BrokenSettings {
    return new BrokenSettings(
      `${this.#paths.config} cannot be used: ${why}. Nothing was changed. To bring the previous ones back: ${PRODUCT.bin} doctor`,
    );
  }

  #migrate(): Config {
    // Read again: another process may have finished the migration while this one waited for the lock.
    const before = readPrivate(this.#paths.config);
    if (before === null) throw this.#broken('it disappeared');
    let data = this.#parse(before) as Record<string, unknown>;
    let version = versionOf(data) ?? 0;
    if (version === this.#current) return this.#validate(data);
    this.#backup(before);
    try {
      while (version < this.#current) {
        const step = this.#migrations[version];
        if (!step) throw new StateError(`there is no migration from format ${version}`);
        data = { ...step(structuredClone(data)), version: version + 1 };
        version++;
      }
      const config = this.#validate(data);
      writePrivate(this.#paths.config, `${JSON.stringify(config, null, 2)}\n`);
      return config;
    } catch (error) {
      if (readPrivate(this.#paths.config) !== before) writePrivate(this.#paths.config, before);
      throw new StateError(
        `The settings could not be converted to the current format, so the old file was kept: ${(error as Error).message}`,
      );
    }
  }

  /** Read, change and write under one lock. The previous text is backed up before every change. */
  update(change: (config: Config) => Config, initial: Config | null = null): Config {
    ensurePrivateDir(this.#paths.configDir);
    // Outside the lock, because loading an older file takes the same lock to migrate it.
    this.load();
    return withLock(this.#paths.stateLock, () => {
      const before = readPrivate(this.#paths.config);
      const old = before === null ? initial : this.#validate(this.#parse(before));
      if (!old) throw new StateError('There are no settings yet.');
      const next = ConfigSchema.parse(change(structuredClone(old)));
      const text = `${JSON.stringify(next, null, 2)}\n`;
      if (text === before) return next;
      if (before !== null) this.#backup(before);
      writePrivate(this.#paths.config, text);
      return next;
    });
  }

  #backup(text: string): string {
    ensurePrivateDir(this.#paths.backups);
    const stamp = new Date(this.#now()).toISOString().replaceAll(/[-:.]/g, '');
    const existing = new Set(this.backups());
    let name = `config-${stamp}.json`;
    for (let n = 2; existing.has(name); n++) name = `config-${stamp}-${n}.json`;
    writePrivate(path.join(this.#paths.backups, name), text);
    for (const old of this.backups().slice(KEPT_BACKUPS)) removePrivate(path.join(this.#paths.backups, old));
    return name;
  }

  /** Whether an older version could help: this one cannot be read, and there is one. */
  isBroken(): boolean {
    try {
      this.load();
      return false;
    } catch (error) {
      return error instanceof BrokenSettings && this.backups().length > 0;
    }
  }

  /** Newest first. */
  backups(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.#paths.backups);
    } catch {
      return [];
    }
    const order = (name: string): [string, number] => {
      const match = /^config-(\d{8}T\d{9}Z)(?:-(\d+))?/.exec(name)!;
      return [match[1]!, Number(match[2] ?? 1)];
    };
    return names
      .filter((name) => BACKUP_NAME.test(name))
      .sort((a, b) => {
        const [x, y] = [order(a), order(b)];
        return x[0] === y[0] ? y[1] - x[1] : x[0] < y[0] ? 1 : -1;
      });
  }

  /** Puts the newest usable backup back. The replaced file becomes a backup itself, so this can be undone. */
  rollback(): string {
    return withLock(this.#paths.stateLock, () => {
      const current = readPrivate(this.#paths.config);
      for (const name of this.backups()) {
        const text = readPrivate(path.join(this.#paths.backups, name));
        if (text === null || text === current) continue;
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch {
          continue;
        }
        if (!ConfigSchema.safeParse(data).success) continue;
        if (current !== null) this.#backup(current);
        writePrivate(this.#paths.config, text);
        return name;
      }
      throw new StateError(`There is no usable backup in ${this.#paths.backups}.`);
    });
  }
}
