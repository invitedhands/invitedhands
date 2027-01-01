import { join } from 'node:path';
import { bareEnvironment, HERE, neutralFolder, partOfWindows } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';

/**
 * Who a file or folder belongs to on Windows, and who else may use it. The permission bits of Linux and macOS say
 * nothing there, so Windows itself is asked, through the PowerShell that is part of it.
 */
export interface Rights {
  readonly platform: NodeJS.Platform;
  /** What the script printed, or null when it failed. It finds the path in `$p`, never in its own text. */
  powershell(script: string, path: string): Promise<string | null>;
}

export const RIGHTS: Rights = {
  platform: HERE.platform,
  async powershell(script, path) {
    const cwd = neutralFolder();
    const { reason, code, stdout } = await runManaged({
      file: partOfWindows('WindowsPowerShell\\v1.0\\powershell.exe', HERE),
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      cwd,
      env: { ...bareEnvironment(join(cwd, 'nonexistent')), INVITEDHANDS_PATH: path },
      // A busy Windows can take more than half a minute to start PowerShell.
      timeout_ms: 120_000,
      max_stdout: 64 * 1024,
    });
    return reason === 'exited' && code === 0 ? stdout.toString('utf8') : null;
  },
};

const BEGIN = [
  "$ErrorActionPreference = 'Stop'",
  '$p = $env:INVITEDHANDS_PATH',
  '$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
];

/** Prints this account, the attributes, and the owner and rights in the writing of Windows (SDDL). */
const LOOK = [
  ...BEGIN,
  '$a = [System.IO.File]::GetAttributes($p)',
  '$s = if ([System.IO.Directory]::Exists($p)) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }',
  '$me.Value',
  '[int]$a',
  "$s.GetSecurityDescriptorSddlForm('Owner, Access')",
].join('; ');

/** Makes this account the owner, and leaves only it and Windows itself with rights, also to what is made inside. */
const LOCK = [
  ...BEGIN,
  '$s = [System.Security.AccessControl.DirectorySecurity]::new()',
  '$s.SetOwner($me)',
  '$s.SetAccessRuleProtection($true, $false)',
  "foreach ($who in $me, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')) { $s.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($who, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')) }",
  '[System.IO.Directory]::SetAccessControl($p, $s)',
].join('; ');

export async function makePrivate(folder: string, rights: Rights = RIGHTS): Promise<void> {
  if ((await rights.powershell(LOCK, folder)) === null)
    throw new Error('the folder could not be closed to other users of this computer');
}

/** The system and administrators, who may do everything anyway. An elevated program's folders belong to the latter. */
const WINDOWS_ITSELF = ['SY', 'S-1-5-18', 'BA', 'S-1-5-32-544'];
/** Whoever the owner is, which is checked by itself. */
const OF_THE_OWNER = ['CO', 'S-1-3-0', 'OW', 'S-1-3-4'];

const ACE = /\(([AD]);[A-Z]*;[A-Za-z0-9]*;[^;()]*;[^;()]*;([\w-]+)\)/g;
const SDDL =
  /^O:([\w-]+?)(?:G:[\w-]+?)?D:(?:P|AR|AI)*((?:\([AD];[A-Z]*;[A-Za-z0-9]*;[^;()]*;[^;()]*;[\w-]+\))*)$/;

interface Found {
  /** It belongs to this account or to Windows, and is no link of any kind. */
  ours: boolean;
  /** Nobody else has any right to it. */
  private: boolean;
}

const REPARSE_POINT = 0x400;

/** Anything that is not understood counts against it. */
export function judgeRights(printed: string): Found {
  const no = { ours: false, private: false };
  const [own, attributes, sddl] = printed.trim().split(/\r?\n/);
  if (!own?.startsWith('S-1-') || !/^\d+$/.test(attributes ?? '')) return no;
  const [, owner, list] = SDDL.exec(sddl ?? '') ?? [];
  if (owner === undefined || list === undefined) return no;
  // The first account of a computer has a short name of its own.
  const me = (who: string): boolean => who === own || (who === 'LA' && own.endsWith('-500'));
  const ours = (Number(attributes) & REPARSE_POINT) === 0 && (me(owner) || WINDOWS_ITSELF.includes(owner));
  const others = [...list.matchAll(ACE)].some(
    ([, kind, who]) =>
      kind === 'A' && !me(who!) && !WINDOWS_ITSELF.includes(who!) && !OF_THE_OWNER.includes(who!),
  );
  return { ours, private: ours && !others };
}

export async function lookAt(path: string, rights: Rights = RIGHTS): Promise<Found> {
  return judgeRights((await rights.powershell(LOOK, path)) ?? '');
}
