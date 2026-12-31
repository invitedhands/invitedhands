// Lets the tests run on Linux with files that behave as on Windows, where a real computer showed us that they do:
//   node --import ./tools/like-windows.mjs --test <files>
// Only for these five things. Programs, rights and paths stay those of Linux, so passing here proves nothing about Windows.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

const real = { ...fs };
const { O_CREAT, O_TRUNC } = fs.constants;

const fail = (code, call, file) => {
  throw Object.assign(new Error(`${code}: as on Windows, ${call} '${file}'`), {
    code,
    syscall: call,
    path: file,
  });
};

/** 1. The name of a file is found whatever its capital letters are, and with both kinds of slashes. */
const found = (named) => {
  if (typeof named !== 'string' || real.existsSync(named)) return named;
  const file = named.replaceAll('\\', '/');
  if (real.existsSync(file)) return file;
  const folder = path.dirname(file);
  if (folder === file) return file;
  const parent = found(folder);
  if (!real.existsSync(parent) || !real.statSync(parent).isDirectory()) return file;
  const wanted = path.basename(file).toLowerCase();
  const name = real.readdirSync(parent).find((other) => other.toLowerCase() === wanted);
  return name === undefined ? file : path.join(parent, name);
};
for (const name of ['existsSync', 'lstatSync', 'statSync', 'readFileSync'])
  fs[name] = (file, ...rest) => real[name](found(file), ...rest);
const native = real.realpathSync.native;
fs.realpathSync = Object.assign((file, ...rest) => real.realpathSync(found(file), ...rest), {
  native: (file, ...rest) => native(found(file), ...rest),
});

/** 2. A file that exists cannot be opened and emptied in one step, unless it may also be created. */
const checked = (file, flags) => {
  if (typeof flags === 'number' && flags & O_TRUNC && !(flags & O_CREAT)) fail('EINVAL', 'open', file);
  return typeof flags === 'number' && flags & O_CREAT ? file : found(file);
};
const { open, rm } = fs.promises;
fs.openSync = (file, flags, ...rest) => real.openSync(checked(file, flags), flags, ...rest);
fs.promises.open = async (file, flags, ...rest) => open(checked(file, flags), flags, ...rest);

/** 3. Lists of files that go into folders have the slashes of Windows. */
const turned = (names) => names.map((name) => (typeof name === 'string' ? name.replaceAll('/', '\\') : name));
fs.readdirSync = (folder, options) => {
  const names = real.readdirSync(folder, options);
  return options?.recursive ? turned(names) : names;
};
fs.globSync = (...args) => turned(real.globSync(...args));

/** 4. A folder stays while a lock inside of it is held, or while a program of ours runs in it. */
const linkTo = (link) => {
  try {
    return real.readlinkSync(link);
  } catch {
    return '';
  }
};
const inUse = (folder) => {
  const inside = (file) => file === folder || file.startsWith(`${folder}/`);
  const locks = real.readdirSync('/proc/self/fd').map((number) => linkTo(`/proc/self/fd/${number}`));
  const programs = real
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map((number) => linkTo(`/proc/${number}/cwd`));
  return locks.find((file) => file.endsWith('.lock') && inside(file)) ?? programs.find(inside);
};
const free = (folder) => {
  const by = typeof folder === 'string' ? inUse(path.resolve(folder)) : undefined;
  if (by) fail('EBUSY', 'rm', by);
};
fs.rmSync = (folder, options) => {
  free(folder);
  real.rmSync(folder, options);
};
fs.promises.rm = async (folder, options) => {
  free(folder);
  await rm(folder, options);
};

/** 5. A module is given to Node by its address, `file:///C:/a.ts`. The path `C:\a.ts` looks like an address of its own. */
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const start = childProcess[name];
  const checkedStart =
    (begin) =>
    (file, args, ...rest) => {
      if (Array.isArray(args))
        for (const [index, word] of args.entries())
          if (/^--(?:import|loader|test-reporter)$/.test(word) && path.isAbsolute(args[index + 1] ?? ''))
            throw new Error(`as on Windows: ${word} needs the address of a file and not its path`);
      return begin(file, args, ...rest);
    };
  childProcess[name] = checkedStart(start);
  // `execFile` has a second form for `promisify`.
  if (start[promisify.custom]) childProcess[name][promisify.custom] = checkedStart(start[promisify.custom]);
}

syncBuiltinESMExports();
