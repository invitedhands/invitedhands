// For whoever publishes this program, and for everybody who wants to look at what was published:
//   keys               makes the two keys, once, and puts a copy of this program next to the usual one.
//                      It asks where they should live, and a USB stick is best
//   check [1.4.0]      makes a version again and compares it with npm. Needs no key
// Only that copy signs, because whoever has our GitHub account can change the files here:
//   sign               signs the newest commit at GitHub as a new version
//   end 1.4.0          ends a version that has a hole, on every computer
//   end-key            ends the usual key after it was stolen, with the one on paper
//   keys --replace     makes two new ones after that
// `sign` and `end` take the key on paper instead with `--paper`. Nothing is published by this. Only
// `end` and `end-key` send something: the public line that ends it, to the public board, once there is one.
import { parseArgs } from 'node:util';

// Node says each time that a function for TypeScript may still change. Whoever signs can do nothing about it.
process.removeAllListeners('warning');

const COMMANDS = ['keys', 'sign', 'end', 'end-key', 'check'];

function read() {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { paper: { type: 'boolean' }, replace: { type: 'boolean' }, key: { type: 'string' } },
    });
    return COMMANDS.includes(positionals[0])
      ? { command: positionals[0], rest: positionals.slice(1), values }
      : null;
  } catch {
    return null;
  }
}

const asked = read();
if (asked) {
  const { publisher } = await import('./publisher/main.ts');
  process.exitCode = await publisher(asked);
} else {
  const start = process.argv[1].includes(' ') ? `"${process.argv[1]}"` : process.argv[1];
  console.log(`Type one of these:\n${COMMANDS.map((name) => `  node ${start} ${name}`).join('\n')}`);
  process.exitCode = 2;
}
