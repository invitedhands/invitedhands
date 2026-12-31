import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { CommandOutcome } from '../../src/contracts.ts';
import { runCommand, unprepared } from '../../src/sandbox/commands.ts';
import { findEngine } from '../../src/sandbox/engine.ts';
import { SandboxError } from '../../src/sandbox/errors.ts';
import { ensureImage } from '../../src/sandbox/images.ts';
import { ALPINE, docker } from './docker-helpers.ts';
import { memory, tempDir, tree } from './helpers.ts';

/**
 * Needs Docker. Unusual images, made here from a small one, so that a run does not use up the downloads that a registry
 * allows. Run with `node --test <this file>`.
 */

const name = (): string => `invitedhands-test-${randomBytes(6).toString('hex')}`;

/** Alpine after one command, with one more setting. */
function changed(t: TestContext, setting: string, ...command: string[]): string {
  const image = name();
  docker('run', '--name', image, '--network=none', '--log-driver=none', ALPINE, ...command);
  t.after(() => docker('rm', '--force', '--volumes', image));
  docker('commit', '--change', setting, image, image);
  t.after(() => docker('rmi', image));
  return image;
}

async function run(
  t: TestContext,
  make: () => string,
  command: string,
  volumes: string[] = [],
): Promise<CommandOutcome & { log: string }> {
  const { engine } = await findEngine(tempDir(t));
  assert.ok(engine);
  await ensureImage(engine, ALPINE);
  return runCommand(engine, {
    image: { reference: make(), volumes },
    prepared: unprepared(memory({ 'a.txt': 'here\n' })),
    command: { kind: 'test', run: command },
    wall_clock_ms: 10_000,
  });
}

const refused = (message: RegExp) => (error: unknown) =>
  error instanceof SandboxError && error.code === 'unsupported_project' && message.test(error.message);

test('a folder that the image declares as a volume is small and in memory, not on the disk of this computer', async (t) => {
  const command = [
    'grep " /data " /proc/self/mountinfo',
    'df -m /data | awk \'NR > 1 { print "SIZE " $2 }\'',
    'dd if=/dev/zero of=/data/x bs=1M count=65',
  ].join('; ');
  const { outcome, log } = await run(t, () => changed(t, 'VOLUME /data', 'mkdir', '/data'), command, [
    '/data',
  ]);
  assert.equal(outcome, 'fail', log);
  assert.match(log, / \/data .* - tmpfs [\s\S]*SIZE 64\n[\s\S]*No space left on device/);
});

test('an image without tar or without a shell is given back with that reason', async (t) => {
  await assert.rejects(
    run(t, () => changed(t, 'LABEL x=y', 'rm', '/bin/tar'), 'true'),
    refused(/no `tar`/),
  );
  const empty = (): string => {
    const image = name();
    const archive = execFileSync('tar', ['-cf', '-', '-C', tree(t, { 'a.txt': 'x' }), 'a.txt']);
    execFileSync('docker', ['import', '-', image], { input: archive, stdio: ['pipe', 'ignore', 'inherit'] });
    t.after(() => docker('rmi', image));
    return image;
  };
  await assert.rejects(run(t, empty, 'true'), refused(/no shell/));
});
