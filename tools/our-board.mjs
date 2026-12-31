// For whoever runs a public board on Cloudflare, see packages/board/README.md:
//   new <folder> <address>       makes a folder for a board to try things with. --real for one that counts.
//                                Its data stays in the European Union. --data-in us or anywhere changes that
//   up <folder>                  puts it on the internet, and later every newer version of the program.
//                                --github-key asks for a new key that reads GitHub
//   look <folder>                says how it is
//   stop <folder> [releases]     nothing new is handed out and no pull request opens, or only the second
//   go <folder> [work]           both again, or only the first
//   ask <folder> <action> ...    everything else that an operator may do, such as
//                                revoke_owner login=somebody
//   back <folder> <day> <time>   sets everything it knows back to that moment, at most 30 days ago, such as
//                                2026-12-29 14:00 by the clock of this computer. "back <folder> undo" undoes it
//   delete <folder>              takes it off the internet, with everything it knows
// `up` and `delete` sign in to Cloudflare for as long as they run, and sign out again.
import { parseArgs } from 'node:util';

const NEEDS = { new: 2, up: 1, look: 1, stop: 1, go: 1, ask: 2, back: 2, delete: 1 };

function read() {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        real: { type: 'boolean' },
        'github-key': { type: 'boolean' },
        'data-in': { type: 'string' },
      },
    });
    const [command, ...rest] = positionals;
    return Object.hasOwn(NEEDS, command) && rest.length >= NEEDS[command] ? { command, rest, values } : null;
  } catch {
    return null;
  }
}

const asked = read();
if (asked) {
  const { ourBoard } = await import('./our-board/main.ts');
  process.exitCode = await ourBoard(asked);
} else {
  console.log(
    [
      'Type one of these:',
      '  node tools/our-board.mjs new <folder> <address> [--real] [--data-in us|anywhere]',
      ...['up', 'look', 'stop', 'go', 'delete'].map((name) => `  node tools/our-board.mjs ${name} <folder>`),
      '  node tools/our-board.mjs back <folder> <day> <time>, or undo',
      'What they do stands in packages/board/README.md, under "Cloudflare".',
    ].join('\n'),
  );
  process.exitCode = 2;
}
