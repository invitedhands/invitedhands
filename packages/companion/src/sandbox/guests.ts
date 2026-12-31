import { readFileSync } from 'node:fs';

/** The programs that run inside containers, and how they get there. None of them runs on this computer. */

const guest = (name: string): string => readFileSync(new URL(`./guest/${name}`, import.meta.url), 'utf8');
export const NODE_GUEST = guest('node-guest.mjs');
export const PYTHON_GUEST = guest('python_guest.py');
export const REGISTRY_PROXY = guest('registry-proxy.mjs');
export const PREPARE_SCRIPT = guest('prepare.sh');
export const COMMAND_SCRIPT = guest('command.sh');

/**
 * Node repeats its own `--eval` option for every test process, so the guest cannot be passed that way. This loads it
 * from stdin and replaces itself, which keeps it process 1.
 */
const NODE_LOADER = `const fs=require('node:fs');
const read=(n)=>{const b=Buffer.alloc(n);for(let o=0;o<n;){const r=fs.readSync(0,b,o,n-o,null);if(r===0)process.exit(90);o+=r}return b};
fs.writeFileSync('/harness/guest.mjs',read(read(4).readUInt32BE(0)));
process.removeAllListeners('warning');
process.execve(process.execPath,[process.execPath,'--disable-sigusr1','/harness/guest.mjs'],process.env);`;

export const NODE_COMMAND = ['node', '--no-warnings', '-e', NODE_LOADER] as const;
export const PYTHON_COMMAND = ['python', '-I', '-u', '-c', PYTHON_GUEST] as const;

export const lengthPrefix = (length: number): Buffer => {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(length);
  return prefix;
};
