import type { Folder } from '../discovery/folder.ts';

/**
 * Recognises the unchanged text of common licences. Each has a typical sentence near its beginning and one at its end,
 * and a limit for its length. So a file that adds terms of its own, such as "not for companies", is not taken for one
 * of them. GitHub's detection is authoritative; this is only an early hint.
 */
interface Standard {
  name: string;
  begins: RegExp;
  ends: RegExp;
  maxChars: number;
}
/** Several licences end with the same words. */
const NO_LIABILITY = /(?:other dealings in|use or performance of) (?:the|this) software\.?$/;
const STANDARD: Standard[] = [
  {
    name: 'MIT License',
    begins: /permission is hereby granted, free of charge, to any person obtaining a copy/,
    ends: NO_LIABILITY,
    maxChars: 1300,
  },
  {
    name: 'ISC License',
    begins: /permission to use, copy, modify, and\/or distribute this software for any purpose/,
    ends: NO_LIABILITY,
    maxChars: 1000,
  },
  {
    name: 'BSD License',
    begins: /redistribution and use in source and binary forms, with or without modification/,
    ends: /possibility of such damage\.?$/,
    maxChars: 1800,
  },
  {
    name: 'Apache License 2.0',
    begins: /apache license,? version 2\.0, january 2004/,
    ends: /(?:limitations under the license\.?|end of terms and conditions)$/,
    maxChars: 12_500,
  },
  {
    name: 'Mozilla Public License 2.0',
    begins: /mozilla public license,? version 2\.0/,
    ends: /as defined by the mozilla public license, v\. 2\.0\.?$/,
    maxChars: 18_000,
  },
  {
    name: 'GNU Affero General Public License',
    begins: /gnu affero general public license/,
    ends: /gnu\.org\/licenses\/>?\.?$/,
    maxChars: 36_500,
  },
  {
    name: 'GNU Lesser General Public License',
    begins: /gnu lesser general public license/,
    ends: /(?:permanent authorization for you to choose that version for the library\.?|that's all there is to it!)$/,
    maxChars: 28_000,
  },
  {
    name: 'GNU General Public License',
    begins: /gnu general public license/,
    ends: /(?:why-not-lgpl\.html>?\.?|public license instead of this license\.?|ty coon, president of vice)$/,
    maxChars: 37_000,
  },
  {
    name: 'The Unlicense',
    begins: /this is free and unencumbered software released into the public domain/,
    ends: /unlicense\.org\/?>?$/,
    maxChars: 1400,
  },
];
/** Who owns it is different in each project, and stands above the text. A title is all that may stand there as well. */
const OWNER = /^[^\p{L}\n]*(?:copyright\b|all rights reserved)[^\n]{0,200}$/gimu;
const TITLE_CHARS = 80;

const flat = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

function standardLicence(text: string): string | null {
  const whole = flat(text);
  const rest = flat(text.replace(OWNER, ' '));
  const found = STANDARD.find(({ begins, ends, maxChars }) => {
    const at = rest.search(begins);
    return at >= 0 && at <= TITLE_CHARS && ends.test(rest) && whole.length <= maxChars;
  });
  return found?.name ?? null;
}

export const LICENCE_FILES = [
  'LICENSE',
  'LICENSE.md',
  'LICENSE.txt',
  'LICENCE',
  'LICENCE.md',
  'LICENCE.txt',
  'COPYING',
];

export function localLicence(
  folder: Folder,
  alsoTry: string | null = null,
): { file: string; name: string } | null {
  for (const file of new Set([...(alsoTry ? [alsoTry] : []), ...LICENCE_FILES])) {
    const read = folder.read(file, 200 * 1024);
    const name = read.ok ? standardLicence(read.text) : null;
    if (name) return { file, name };
  }
  return null;
}
