// Makes the package for npm out of the source, with Node alone: node tools/make-package.mjs [new folder [source]]
// It prints one fingerprint for all files together. With a folder, the package is written there, and next to it a list
// with the fingerprint of each file, which `sha256sum --check` can read. `source` is another copy of this project.
// Nothing is published.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { listOf, makePackage, sha256 } from './make-package/build.ts';
import { readSource } from './make-package/read.ts';

const [folder, source] = process.argv.slice(2);
if (folder && existsSync(folder)) throw new Error(`${folder} is there already. Name a new folder.`);
const made = makePackage(readSource(source));
const list = listOf(made);
if (folder) {
  for (const [name, bytes] of made) {
    const file = path.join(folder, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  writeFileSync(`${folder}.sha256`, list);
}
console.log(`${made.size} files, all together ${sha256(list)}, made with Node.js ${process.versions.node}`);
