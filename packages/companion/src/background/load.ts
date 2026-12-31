import { cpus, networkInterfaces } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { HERE, partOfWindows } from '../platform/computer.ts';
import type { Step } from './entry.ts';
import type { RunSystem } from './timer.ts';

/** Whether the computer has something better to do. The person must never notice that somebody else gets help. */

const LOOK_MS = 10_000;
const BUSY = 0.5;

type Times = readonly { times: Readonly<Record<string, number>> }[];

const sum = (list: Times, of: (times: Readonly<Record<string, number>>) => number): number =>
  list.reduce((total, { times }) => total + of(times), 0);

/** From 0 to 1, over all processors together. */
function shareBetween(before: Times, after: Times): number {
  const all = (times: Readonly<Record<string, number>>): number =>
    Object.values(times).reduce((total, ms) => total + ms, 0);
  const passed = sum(after, all) - sum(before, all);
  const idle = sum(after, ({ idle = 0 }) => idle) - sum(before, ({ idle = 0 }) => idle);
  return passed <= 0 ? 0 : 1 - idle / passed;
}

export async function isBusy(sleep: (ms: number) => Promise<void> = wait, look: () => Times = cpus) {
  const before = look();
  await sleep(LOOK_MS);
  return shareBetween(before, look()) > BUSY;
}

/** Linux and Windows do not even start us on battery. A Mac has no such setting, so there we ask. */
export async function onBattery(platform: NodeJS.Platform, run: RunSystem): Promise<boolean> {
  if (platform !== 'darwin') return false;
  const { out } = await run({ file: '/usr/bin/pmset', args: ['-g', 'batt'] });
  return /drawing from 'Battery Power'/.test(out);
}

/** Every iPhone that shares its connection uses this small network, and no usual router does. */
const IPHONE = /^172\.20\.10\.\d+\/28$/;
/** The Linux program for connections answers with a number: 1 is "costs money", 3 is "probably costs money". */
const NETWORK_MANAGER = 'org.freedesktop.NetworkManager';
const ASK_LINUX = ['--system', '--auto-start=no', 'get-property', NETWORK_MANAGER];
const COSTS = /^u [13]\s*$/;
/**
 * Three words: `Fixed` or `Variable` means "costs money", then `True` for abroad and `True` for a used up data plan. After
 * https://learn.microsoft.com/en-us/uwp/api/windows.networking.connectivity.connectioncost, and never tried with a phone.
 */
const COST_ON_WINDOWS =
  '$p = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType=WindowsRuntime]::GetInternetConnectionProfile(); if ($p) { $c = $p.GetConnectionCost(); "{0} {1} {2}" -f $c.NetworkCostType, $c.Roaming, $c.OverDataLimit }';
/** The newer PowerShell cannot answer it, and not everybody has that one. */
export const askWindows = (): Step => ({
  file: partOfWindows('WindowsPowerShell\\v1.0\\powershell.exe', HERE),
  args: ['-NoProfile', '-NonInteractive', '-Command', COST_ON_WINDOWS],
});
const WINDOWS_COSTS = /^(?:Fixed|Variable)\b|\bTrue\b/i;

/**
 * Whether the way to the internet leads through a phone, or somewhere else where data costs money. One job can load up
 * to 150 MB. Not found out: an Android phone on a Mac, which has no command that says so.
 */
export async function onPhone(
  platform: NodeJS.Platform,
  run: RunSystem,
  networks: typeof networkInterfaces = networkInterfaces,
): Promise<boolean> {
  const all = Object.values(networks()).flatMap((addresses) => addresses ?? []);
  if (all.some(({ cidr }) => IPHONE.test(cidr ?? ''))) return true;
  if (platform === 'linux') {
    const args = [...ASK_LINUX, '/org/freedesktop/NetworkManager', NETWORK_MANAGER, 'Metered'];
    const { code, out } = await run({ file: '/usr/bin/busctl', args });
    return code === 0 && COSTS.test(out);
  }
  if (platform === 'win32') {
    const { code, out } = await run(askWindows());
    return code === 0 && WINDOWS_COSTS.test(out.trim());
  }
  return false;
}
