import { PRODUCT } from '@invitedhands/protocol';
import { type Computer, localAppData, partOfWindows, pathOf } from '../platform/index.ts';

/**
 * What the computer's own timer is told. It starts this program once an hour, and in between nothing of ours runs. It
 * needs no administrator, works while the person is logged in, and stands where they can see it.
 */

/** How this program is started again, long after the terminal of now is closed. */
export interface Start {
  node: string;
  script: string;
  /** Only names of folders. A timer knows less than a terminal does. */
  env: Readonly<Record<string, string>>;
}

export interface Step {
  file: string;
  args: string[];
  /** For the few that need longer than a moment. */
  minutes?: number;
}

export interface Entry {
  /** Where the person finds it, for one sentence. */
  where: string;
  files: { path: string; text: string; encoding?: 'utf16le' }[];
  check: Step[];
  on: Step[];
  /** Also right when only a part of it is there. */
  off: Step[];
  /** After the files are gone, where the system has to hear of that. */
  after?: Step;
  /** Works only as long as the timer still knows it. */
  known: Step;
  /** Starts it now, the same way as the timer does. */
  once: Step;
}

export const COMMAND = 'background';
const NAME = PRODUCT.bin;
const ABOUT = `${PRODUCT.name}: looks for one job. To end this: ${PRODUCT.bin} schedule off`;
/** The longest job has 120 minutes. This is only for one that is stuck. */
const LONGEST_HOURS = 3;

export interface Where extends Computer {
  home: string;
  /** Where the program was started. No file of ours goes there because a variable says so. */
  cwd?: string;
  /** The number of the person. Windows has none. */
  uid: number | null;
}

/** `minute`: when in the hour, so that not everybody asks at the same moment. */
export function entryFor(here: Where, start: Start, minute: number): Entry {
  if (here.platform === 'win32') return forWindows(here, start, minute);
  if (here.platform === 'darwin') return forMac(here, start, minute);
  return forLinux(here, start);
}

/** Why these names cannot be written into an entry, or null. Nobody has such folders, and guessing would be worse. */
export const oddName = ({ node, script, env }: Start): string | null =>
  [node, script, ...Object.values(env)].find((text) => /[\p{Cc}"%]/u.test(text)) ?? null;

// ---------------------------------------------------------------- Linux

const inUnit = (text: string): string => text.replaceAll('\\', '\\\\');

function forLinux({ home, env, platform }: Where, start: Start): Entry {
  const { join, isAbsolute } = pathOf({ platform });
  const settings =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, '.config');
  const file = (kind: string): string => join(settings, 'systemd', 'user', `${NAME}.${kind}`);
  const program = '/usr/bin/systemctl';
  const user = (...args: string[]): Step => ({ file: program, args: ['--user', ...args] });
  // A `$` in a command stands for a variable. In the other lines it does not.
  const word = (text: string): string => `"${inUnit(text).replaceAll('$', '$$$$')}"`;
  return {
    where: `the timer of your system (systemd), under the name ${NAME}`,
    files: [
      {
        path: file('service'),
        text: `[Unit]
Description=${ABOUT}
ConditionACPower=true
ConditionPathExists=${inUnit(start.node)}
ConditionPathExists=${inUnit(start.script)}

[Service]
Type=oneshot
ExecStart=${word(start.node)} ${word(start.script)} ${COMMAND}
${Object.entries(start.env)
  .map(([name, value]) => `Environment="${name}=${inUnit(value)}"\n`)
  .join('')}Nice=19
CPUSchedulingPolicy=batch
IOSchedulingClass=idle
TimeoutStartSec=${LONGEST_HOURS}h
StandardOutput=null
`,
      },
      {
        path: file('timer'),
        text: `[Unit]
Description=${ABOUT}

[Timer]
OnCalendar=hourly
RandomizedDelaySec=50min

[Install]
WantedBy=timers.target
`,
      },
    ],
    check: [user('show', '--property=Version', '--value')],
    on: [user('daemon-reload'), user('enable', '--now', '--quiet', `${NAME}.timer`)],
    // `disable` does nothing for a timer whose files were deleted while it runs. `stop` ends that one too.
    off: [user('disable', '--now', '--quiet', `${NAME}.timer`), user('stop', '--quiet', `${NAME}.timer`)],
    after: user('daemon-reload'),
    known: user('is-active', '--quiet', `${NAME}.timer`),
    once: user('start', '--no-block', `${NAME}.service`),
  };
}

// ---------------------------------------------------------------- Mac

const inXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function forMac({ home, uid }: Where, start: Start, minute: number): Entry {
  const path = `${home}/Library/LaunchAgents/${NAME}.plist`;
  const domain = `gui/${uid}`;
  const launchctl = (...args: string[]): Step => ({ file: '/bin/launchctl', args });
  const strings = [start.node, start.script, COMMAND].map((text) => `    <string>${inXml(text)}</string>`);
  const names = Object.entries(start.env).map(
    ([name, value]) => `    <key>${inXml(name)}</key>\n    <string>${inXml(value)}</string>`,
  );
  return {
    where: `System Settings, General, Login Items. The file is ${path}`,
    files: [
      {
        path,
        // A set minute and not a distance, because then a Mac that slept starts it once after it wakes up.
        text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${ABOUT} -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${NAME}</string>
  <key>ProgramArguments</key>
  <array>
${strings.join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${names.join('\n')}
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
  <key>Nice</key>
  <integer>19</integer>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
`,
      },
    ],
    check: [launchctl('print', domain)],
    on: [launchctl('bootstrap', domain, path)],
    off: [launchctl('bootout', `${domain}/${NAME}`)],
    known: launchctl('print', `${domain}/${NAME}`),
    once: launchctl('kickstart', `${domain}/${NAME}`),
  };
}

// ---------------------------------------------------------------- Windows

/** Readable for the script host of Windows whatever its language is set to. */
const inScript = (text: string): string =>
  JSON.stringify(text).replace(
    /[^\x20-\x7e]/g,
    (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

function forWindows({ home, env, platform, cwd }: Where, start: Start, minute: number): Entry {
  const here = { platform, env };
  const { join } = pathOf(here);
  const folder = join(localAppData(env, home, cwd), PRODUCT.slug, 'State');
  const [script, form] = [join(folder, 'background.js'), join(folder, 'background.xml')];
  const task = (...args: string[]): Step => ({ file: partOfWindows('schtasks.exe', here), args });
  const command = `"${start.node}" "${start.script}" ${COMMAND}`;
  return {
    where: `the Task Scheduler of Windows, under the name ${NAME}`,
    files: [
      {
        path: script,
        // Started directly, Node would open a black window every hour.
        text: `// ${ABOUT}\r\nnew ActiveXObject("WScript.Shell").Run(${inScript(command)}, 0, true);\r\n`,
      },
      {
        path: form,
        encoding: 'utf16le',
        text: `\ufeff<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${inXml(ABOUT)}</Description>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <Repetition>
        <Interval>PT1H</Interval>
        <Duration>P1D</Duration>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2026-01-01T00:${String(minute).padStart(2, '0')}:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>true</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT${LONGEST_HOURS}H</ExecutionTimeLimit>
    <Priority>8</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${inXml(partOfWindows('wscript.exe', here))}</Command>
      <Arguments>//B //Nologo //E:JScript "${inXml(script)}"</Arguments>
    </Exec>
  </Actions>
</Task>
`.replaceAll('\n', '\r\n'),
      },
    ],
    check: [],
    on: [task('/Create', '/TN', NAME, '/XML', form, '/F')],
    off: [task('/Delete', '/TN', NAME, '/F')],
    known: task('/Query', '/TN', NAME),
    once: task('/Run', '/TN', NAME),
  };
}
