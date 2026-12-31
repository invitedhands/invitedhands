import { realpathSync } from 'node:fs';
import path from 'node:path';
import { lstatOrNull } from '../state/files.ts';

/**
 * The timer starts Git, the assistant and `gh` with the logins of the person, for as long as the entry is there. So it
 * must not look for them where a project can put files. An environment of Python that is switched on, or `direnv`, puts
 * such folders in front of all others.
 */

const MARKS = ['.git', '.hg', '.jj', '.envrc'];
/** These are Git projects as well, but they are the person's own tools. Homebrew is one. */
const TOOLS = ['/opt/homebrew', '/usr/local'];

const real = (folder: string): string => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};

/** Settings in Git, and what installs programs into a hidden folder there: nvm, pyenv, asdf. */
const isOwn = (root: string, home: string): boolean =>
  root === home ||
  TOOLS.includes(root) ||
  (path.dirname(root) === home && path.basename(root).startsWith('.'));

export function isOfAProject(folder: string, homeFolder: string): boolean {
  const [start, home] = [real(folder), real(homeFolder)];
  if (lstatOrNull(path.join(start, '..', 'pyvenv.cfg'))) return true;
  for (let root = start; ; root = path.dirname(root)) {
    if (MARKS.some((mark) => lstatOrNull(path.join(root, mark)))) return !isOwn(root, home);
    if (root === path.dirname(root)) return false;
  }
}
