import { NO_VERSIONS, type VersionList } from '../own-versions.ts';
import { type Db, setting } from './db.ts';

/** The signed lines about versions of our own program, see `own-versions.ts`. */

export function versionList(db: Db): VersionList {
  const found = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'versions'`);
  return found ? (JSON.parse(found.value) as VersionList) : NO_VERSIONS;
}

/** False when somebody else was faster, and this one was made from an older list. */
export function keepVersions(db: Db, next: VersionList): boolean {
  return db.tx(() => {
    if (versionList(db).change !== next.change) return false;
    setting(db, 'versions', JSON.stringify({ ...next, change: next.change + 1 } satisfies VersionList));
    return true;
  });
}
