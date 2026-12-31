import { readFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { endianness } from 'node:os';

/**
 * On Linux every user can list the arguments of all programs, and with them the one-time link that the browser gets.
 * The kernel also says which user a connection belongs to, and nobody can fake that.
 */

const TABLES = ['/proc/net/tcp', '/proc/net/tcp6'];
/**
 * Every program may also call from 127.0.0.2 and all the others that belong to this computer, with a port number that is
 * in use at 127.0.0.1. So a line counts only with exactly this address at both ends.
 */
const ADDRESS = '127.0.0.1';
const [IN_TABLE, MAPPED] =
  endianness() === 'LE' ? ['0100007F', '0000000000000000FFFF0000'] : ['7F000001', '00000000000000000000FFFF'];
const isAddress = (text: string): boolean => text === IN_TABLE || text === MAPPED + IN_TABLE;
const ESTABLISHED = '01';

/** The user who opened the connection between these two ports of 127.0.0.1. Null when it is not in the table. */
export function ownerOf(table: string, from: number, to: number): number | null {
  for (const line of table.split('\n')) {
    const [, local = '', remote = '', state, , , , uid] = line.trim().split(/\s+/);
    const [address = '', port = ''] = local.split(':');
    const [target = '', targetPort = ''] = remote.split(':');
    if (!isAddress(address) || !isAddress(target) || state !== ESTABLISHED) continue;
    if (uid === undefined || !/^\d+$/.test(uid)) continue;
    if (Number.parseInt(port, 16) === from && Number.parseInt(targetPort, 16) === to) return Number(uid);
  }
  return null;
}

export interface System {
  platform: NodeJS.Platform;
  /** Our own user. Undefined on Windows. */
  uid: number | undefined;
  read: (table: string) => string;
}

const REAL: System = {
  platform: process.platform,
  uid: process.getuid?.(),
  read: (table) => readFileSync(table, 'utf8'),
};

/** Whether the kernel says who is calling. Elsewhere only the one-time link protects the page. */
export const knowsCallers = (platform: NodeJS.Platform): boolean => platform === 'linux';

export function isOurUser({ remoteAddress, remotePort, localPort }: Socket, system = REAL): boolean {
  if (remoteAddress !== ADDRESS) return false;
  if (!knowsCallers(system.platform)) return true;
  if (system.uid === undefined || remotePort === undefined || localPort === undefined) return false;
  for (const table of TABLES) {
    try {
      const owner = ownerOf(system.read(table), remotePort, localPort);
      if (owner !== null) return owner === system.uid;
    } catch {
      // A computer without IPv6 has only the first table.
    }
  }
  // The connection is open while we look, so the browser of this person is always listed. What is not listed comes from
  // somewhere else, for example through a relay into a container, and nobody can say who sits there.
  return false;
}
