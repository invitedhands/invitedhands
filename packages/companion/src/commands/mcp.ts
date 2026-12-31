import { PRODUCT } from '@invitedhands/protocol';
import { noteConversation } from '../background/presence.ts';
import type { Command } from '../command.ts';
import { EXIT, type ExitCode } from '../errors.ts';
import { PROMPTS } from '../mcp/prompts.ts';
import { serve } from '../mcp/server.ts';
import { TOOLS } from '../mcp/tools.ts';
import { startFile } from '../program/own.ts';

const { bin } = PRODUCT;

/** Text to copy. We never edit another program's settings. */
export function hostSnippets(node: string, script: string): string[] {
  const command = [node, script, 'mcp'];
  // A path on Windows cannot contain double quotes, and neither of its two shells agrees on anything else.
  const quoted = (part: string): string =>
    /^[a-z]:\\/i.test(part) ? `"${part}"` : `'${part.replaceAll("'", "'\\''")}'`;
  const shell = command.map((part) => (/^[\w./:@-]+$/.test(part) ? part : quoted(part))).join(' ');
  return [
    'Claude Code, as a command you run yourself:',
    `  claude mcp add --scope user --transport stdio ${bin} -- ${shell}`,
    '',
    'Codex CLI, in ~/.codex/config.toml:',
    `  [mcp_servers.${bin}]`,
    `  command = ${JSON.stringify(node)}`,
    `  args = ${JSON.stringify([script, 'mcp'])}`,
    '  tool_timeout_sec = 3600',
    '',
    'OpenCode 2, in opencode.json:',
    ...JSON.stringify({ mcp: { servers: { [bin]: { type: 'local', command } } } }, null, 2)
      .split('\n')
      .map((line) => `  ${line}`),
    '',
    'Other programs that use "mcpServers":',
    ...JSON.stringify({ mcpServers: { [bin]: { command: node, args: [script, 'mcp'] } } }, null, 2)
      .split('\n')
      .map((line) => `  ${line}`),
  ];
}

const mcp: Command = {
  name: 'mcp',
  summary: 'Connect your assistant, so that it can tell you about projects and ask you.',
  usage: ['mcp --setup', 'mcp'],
  about: [
    'Without options this is a server that your assistant starts by itself and talks to. It can use',
    `${TOOLS.map((tool) => tool.name).join(', ')}.`,
    'It may bring up a project once. Only you can answer, in a window that your assistant opens. Without such a window',
    'nothing starts, and it names the command that asks you the same in a terminal.',
    `Fixed commands, for you to pick there: ${PROMPTS.map(({ name }) => name).join(', ')}.`,
  ],
  options: {
    setup: { type: 'boolean', help: 'Print the settings to copy into your assistant. Changes nothing.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    if (args.flag('setup')) {
      term.print(
        'Copy the part for the assistant that you use. Nothing was changed.',
        '',
        ...hostSnippets(process.execPath, startFile()),
      );
      return EXIT.ok;
    }
    if (term.interactive)
      term.note(
        `This is not for typing. It waits for your assistant to connect. To see how: ${bin} mcp --setup. To stop, press Ctrl+C.`,
      );
    // A new version is tried by starting this once. See `updatesHere`.
    await ctx.deps.updates?.();
    noteConversation(ctx);
    await serve(ctx, ctx.deps.stdin, ctx.deps.stdout);
    return EXIT.ok;
  },
};

export const mcpCommands = [mcp];
