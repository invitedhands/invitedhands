import type { Command } from '../command.ts';
import { MOST_AT_ONCE } from '../maintainer/what-to-do.ts';

const own: Command = {
  name: 'do',
  summary: 'Let your own AI work on your own project.',
  usage: [
    'do 12',
    'do 12 15 18',
    'do "Sort the list by date"',
    'do --labelled',
    'do --check 45',
    'do --go-on',
    'do',
  ],
  about: [
    'Your AI writes a change on this computer and reads it with fresh eyes. You read it, and after your yes it becomes a',
    'pull request in your own project. It needs no account with us, and our noticeboard is not asked.',
    '',
    'Numbers are issues of the project in this folder. Before anything starts, one question shows all jobs. Without',
    'anything, you see what is finished and what waits. There is no limit of ours, and nobody else checks the work.',
    '',
    'There is deliberately no option that answers these questions, so this command works only at a terminal.',
  ],
  options: {
    project: { type: 'string', value: 'owner/name', help: 'Another project than the one in this folder.' },
    check: { type: 'boolean', help: 'Only read these pull requests, and say what it thinks of them.' },
    labelled: { type: 'boolean', help: 'Every open issue that you approved for volunteers with the label.' },
    label: { type: 'string', value: 'name', help: 'The same, with another label.' },
    'go-on': {
      type: 'boolean',
      help: 'Go on with what was stopped, or waited for the allowance of your plan.',
    },
    'at-most': { type: 'string', value: 'number', help: 'Start no more jobs than this. Default: no limit.' },
    settings: { type: 'boolean', help: 'Change which AI works here, how often it reads a change, and more.' },
  },
  positionals: { min: 0, max: MOST_AT_ONCE },
  /** Loaded only now, so that every other command, such as `stop`, starts as fast as before. */
  run: async (ctx, args) => (await import('./do-work.ts')).runDo(ctx, args),
};

export const doCommands = [own];
