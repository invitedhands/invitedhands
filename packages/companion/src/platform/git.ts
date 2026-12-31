import { win32 } from 'node:path';
import { type Computer, HERE } from './computer.ts';

/**
 * Settings that Git needs on this system when it must not read anybody's own. `git` is the path of the program.
 *
 * `/dev/null` stands for an empty settings file everywhere, because Git for Windows translates exactly that name. It
 * does not translate a folder below it: there `/dev/null/post-checkout` would be a file on the drive `C:`, where every
 * user may create folders. So hooks are looked for next to Git, where nobody can write who could not replace Git too.
 *
 * Git for Windows keeps the place of its certificates in the settings that we leave out. Windows has its own.
 */
export const gitSettings = (git: string, here: Computer = HERE): string[] =>
  here.platform === 'win32'
    ? [`core.hooksPath=${win32.join(win32.dirname(git), 'no-hooks')}`, 'http.sslBackend=schannel']
    : ['core.hooksPath=/dev/null'];
