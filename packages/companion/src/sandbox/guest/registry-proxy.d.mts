import type { LookupAddress } from 'node:dns';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';

/** For the tests. The program itself is sent into a container as plain JavaScript. */

export const PORT: number;
export function isPublic(address: string): boolean;
/** The site a TLS client asks for: null when it is something else, undefined while more bytes are needed. */
export function serverName(bytes: Buffer): string | null | undefined;
export function createProxy(options: {
  hosts: readonly string[];
  resolve?: (host: string) => Promise<LookupAddress[]>;
  connect?: (target: { host: string; port: number }) => Socket;
  refused: (what: string) => void;
}): Server;
