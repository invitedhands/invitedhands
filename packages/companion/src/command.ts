import { parseArgs } from 'node:util';
import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from './context.ts';
import { CliError, EXIT, type ExitCode } from './errors.ts';
import { ownVersion } from './program/own.ts';
import { table } from './terminal.ts';

interface OptionSpec {
  type: 'string' | 'boolean';
  multiple?: boolean;
  /** Name of the value in the help text. */
  value?: string;
  help: string;
}

export interface Command {
  name: string;
  summary: string;
  usage: string[];
  about: string[];
  options: Record<string, OptionSpec>;
  /** First words that select an action, such as `projects add`. */
  actions?: string[];
  /** Used when the first word is missing. Without it, an action is required. */
  defaultAction?: string;
  positionals: { min: number; max: number };
  run(ctx: Context, args: Args): Promise<ExitCode>;
}

/** For whoever asks another board than the one this computer knows. */
export const BOARD: OptionSpec = {
  type: 'string',
  value: 'url',
  help: 'Address of the board. Default: the one this computer knows.',
};

export class Args {
  readonly action: string | null;
  readonly rest: string[];
  readonly #values: Record<string, unknown>;
  constructor(action: string | null, rest: string[], values: Record<string, unknown>) {
    this.action = action;
    this.rest = rest;
    this.#values = values;
  }
  flag(name: string): boolean {
    return this.#values[name] === true;
  }
  text(name: string): string | null {
    const value = this.#values[name];
    return typeof value === 'string' ? value : null;
  }
  list(name: string): string[] {
    const value = this.#values[name];
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  }
  /** A whole number within bounds, or null when the option was not given. */
  number(name: string, min: number, max: number): number | null {
    const text = this.text(name);
    if (text === null) return null;
    const value = Number(text);
    if (/^\d{1,9}$/.test(text) && value >= min && value <= max) return value;
    throw new CliError(EXIT.usage, `--${name} must be a whole number from ${min} to ${max}.`);
  }
}

const HELP: OptionSpec = { type: 'boolean', help: 'Show this help.' };

function helpFor(command: Command): string {
  const options = Object.entries({ ...command.options, help: HELP });
  return [
    `${PRODUCT.bin} ${command.name}: ${command.summary}`,
    '',
    'Usage:',
    ...command.usage.map((line) => `  ${PRODUCT.bin} ${line}`),
    '',
    ...command.about,
    ...(command.about.length > 0 ? [''] : []),
    'Options:',
    table(
      options.map(([name, spec]) => [
        `  --${name}${spec.type === 'string' ? ` <${spec.value ?? 'value'}>` : ''}`,
        spec.help,
      ]),
    ),
  ].join('\n');
}

/** Commands that belong together, under the heading that a reader looks for. */
export interface CommandGroup {
  title: string;
  commands: Command[];
}

export function overview(groups: CommandGroup[]): string {
  // One table, so that the columns stay in line from group to group.
  const rows = table(
    groups.flatMap(({ commands }) => commands.map(({ name, summary }) => [`  ${name}`, summary])),
  ).split('\n');
  return [
    `${PRODUCT.name}: help open-source projects that asked for it, with your own AI assistant.`,
    '',
    `New here? To help others:      ${PRODUCT.bin} setup`,
    `To get help with your project: ${PRODUCT.bin} open`,
    `Every command explains itself: ${PRODUCT.bin} <command> --help`,
    `Which version this is:         ${PRODUCT.bin} --version`,
    ...groups.flatMap(({ title, commands }) => ['', `${title}:`, ...rows.splice(0, commands.length)]),
    '',
    'For scripts, a command ends with 0 done, 1 problem found, 2 wrong usage, 3 not set up, 4 not allowed by your',
    'settings, 5 you said no, 6 network or board problem.',
  ].join('\n');
}

export type Parsed = { kind: 'help'; text: string } | { kind: 'run'; command: Command; args: Args };

/**
 * A text may start with a dash, which `parseArgs` refuses after a space. The word after a text option is its value,
 * unless it is one of our own options.
 */
function joinDashValues(args: string[], options: Record<string, { type: 'string' | 'boolean' }>): string[] {
  const joined: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const [arg, next] = [args[index]!, args[index + 1]];
    const takesText = arg.startsWith('--') && options[arg.slice(2)]?.type === 'string';
    const known = next?.startsWith('--') && Object.hasOwn(options, next.slice(2).split('=')[0]!);
    if (takesText && next?.startsWith('-') && !known) {
      joined.push(`${arg}=${next}`);
      index++;
    } else joined.push(arg);
  }
  return joined;
}

/** How the command is written, for the action that was chosen. With `complete`, the shortest line that has a name in it. */
function example({ name, usage }: Command, action: string | null, complete: boolean): string {
  const lines = usage.filter((line) => action === null || line.startsWith(`${name} ${action}`));
  const line = (complete ? lines.find((text) => text.includes('<')) : undefined) ?? lines[0] ?? usage[0]!;
  return `Write it like this: ${PRODUCT.bin} ${line}`;
}

/** Resolves and validates a command line completely, without doing anything. */
export function parseCommandLine(
  argv: string[],
  commands: Command[],
  groups: CommandGroup[] = [{ title: 'Commands', commands }],
): Parsed {
  const [name, ...rest] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    const about = commands.find((command) => command.name === rest[0]);
    return { kind: 'help', text: about ? helpFor(about) : overview(groups) };
  }
  if (name === 'version' || name === '--version' || name === '-v')
    return { kind: 'help', text: `${PRODUCT.bin} ${ownVersion()}` };
  const command = commands.find((candidate) => candidate.name === name);
  if (!command) {
    throw new CliError(
      EXIT.usage,
      `There is no command "${name}".`,
      `Run "${PRODUCT.bin} help" for the list.`,
    );
  }
  const options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }> = {
    help: { type: 'boolean' },
  };
  for (const [option, spec] of Object.entries(command.options)) {
    options[option] = { type: spec.type, ...(spec.multiple ? { multiple: true } : {}) };
  }
  const hint = `Run "${PRODUCT.bin} ${name} --help" to see how it works.`;
  let values: Record<string, unknown>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: joinDashValues(rest, options),
      options,
      allowPositionals: true,
      strict: true,
    }));
  } catch (error) {
    throw new CliError(EXIT.usage, (error as Error).message.split('. ')[0]!.replace(/\.?$/, '.'), hint);
  }
  if (values.help) return { kind: 'help', text: helpFor(command) };
  let action: string | null = null;
  if (command.actions) {
    if (positionals.length > 0 && command.actions.includes(positionals[0]!)) action = positionals.shift()!;
    else if (positionals.length === 0 && command.defaultAction) action = command.defaultAction;
    // Somebody who only knows the name of the command wants to know what it can do.
    else if (positionals.length === 0) return { kind: 'help', text: helpFor(command) };
    else {
      throw new CliError(
        EXIT.usage,
        `"${name}" cannot do "${positionals[0]}". Choose one of: ${command.actions.join(', ')}.`,
        hint,
      );
    }
  }
  const { min, max } = command.positionals;
  if (positionals.length < min || positionals.length > max) {
    throw new CliError(
      EXIT.usage,
      positionals.length < min
        ? `"${name}" needs to know more.`
        : `"${name}" does not know what to do with "${positionals[max]}".`,
      `${example(command, action, positionals.length < min)}\n${hint}`,
    );
  }
  return { kind: 'run', command, args: new Args(action, positionals, values) };
}
