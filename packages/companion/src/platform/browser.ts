import { type Computer, HERE, partOfWindows, variable } from './computer.ts';
import { findProgram } from './programs.ts';

/**
 * GitHub's empty form for a new issue, or its list of the parts of one. What a person or a model wrote stands encoded
 * behind the question mark.
 */
const ISSUES =
  /^https:\/\/github\.com\/[\w-]{1,39}\/[\w.-]{1,100}\/issues(?:\/new\?title=[\w.*+%-]*(?:&body=[\w.*+%-]*)?|\?q=[\w.*+%-]*)$/;
const OWN_PAGE = /^http:\/\/127\.0\.0\.1:\d+\/[\w-]+$/;
/** What Windows takes for an address. */
const LONGEST_ON_WINDOWS = 2000;

/**
 * The system's own way to open an address. Fixed programs, no shell, and only for our own page or one of those.
 *
 * On macOS every user can list the arguments of all programs, so there the browser gets the private file that `leadOn`
 * writes. On Linux some browsers cannot read our folder; there the page itself refuses other users.
 */
export function browserCommand(
  url: string,
  leadOn: (url: string) => string,
  here: Computer = HERE,
): [string, string[]] | null {
  const form = ISSUES.test(url);
  if (!form && !OWN_PAGE.test(url)) return null;
  if (here.platform === 'darwin') return ['/usr/bin/open', [form ? url : leadOn(url)]];
  if (here.platform === 'win32') {
    if (url.length > LONGEST_ON_WINDOWS) return null;
    return [partOfWindows('rundll32.exe', here), ['url.dll,FileProtocolHandler', url]];
  }
  // Without a screen this could start a text browser inside somebody's terminal.
  const screen = variable('DISPLAY', here) || variable('WAYLAND_DISPLAY', here);
  const opener = screen ? findProgram('xdg-open', here) : null;
  return opener ? [opener, [url]] : null;
}

/**
 * Opens a file of our own for reading: a page in the default browser. Without a screen, Linux could start an editor
 * inside somebody's terminal.
 */
export function textCommand(file: string, here: Computer = HERE): [string, string[]] | null {
  const page = file.endsWith('.html');
  if (here.platform === 'darwin') return ['/usr/bin/open', page ? [file] : ['-t', file]];
  if (here.platform === 'win32')
    return page
      ? [partOfWindows('rundll32.exe', here), ['url.dll,FileProtocolHandler', file]]
      : [partOfWindows('notepad.exe', here), [file]];
  const screen = variable('DISPLAY', here) || variable('WAYLAND_DISPLAY', here);
  const opener = screen ? findProgram('xdg-open', here) : null;
  return opener ? [opener, [file]] : null;
}
