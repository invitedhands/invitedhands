import { foldName, hidesText } from './text.ts';

/** Repository-relative path validation and a small, linear-memory glob matcher. */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d) *(\..*)?$/;

/** Returns null when the path is safe, otherwise the reason it is not. */
export function pathProblem(path: string): string | null {
  if (path.length === 0 || path.length > 240) return 'length must be 1-240 characters';
  if (!path.isWellFormed() || path !== path.normalize('NFC')) return 'must be well-formed NFC text';
  if (hidesText(path) || /[\t\r]/.test(path)) return 'contains control or invisible characters';
  if (/[\\:*?"<>|]/.test(path)) return 'contains a character that is unsafe on some platforms';
  if (path.startsWith('/')) return 'must be relative';
  for (const segment of path.split('/')) {
    if (segment === '') return 'contains an empty segment';
    if (segment === '.' || segment === '..') return 'contains a dot segment';
    if (segment !== segment.trim() || segment.endsWith('.')) return 'segment has trailing dot or outer space';
    const name = foldName(segment);
    if (WINDOWS_RESERVED.test(name)) return 'uses a reserved device name';
    // Windows gives long names a short alias: GITHUB~1 opens .github, and GIT~1 opens .git.
    if (/~\d/.test(name)) return 'looks like a Windows short name';
    if (name === '.git') return 'enters Git metadata';
  }
  return null;
}

/** A glob supports `**` as a whole segment, and `*` and `?` inside a segment. */
export function globProblem(glob: string): string | null {
  if (glob.length === 0 || glob.length > 200) return 'length must be 1-200 characters';
  if (!glob.isWellFormed() || hidesText(glob)) return 'contains invalid or invisible characters';
  if (/[\t\r\\[\]{}!:"<>|]/.test(glob)) return 'only *, ** and ? are supported';
  if (glob.startsWith('/')) return 'must be relative';
  if (glob.endsWith('/')) return 'must not end with a slash';
  const segments = glob.split('/');
  if (segments.length > 20) return 'too many segments';
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return 'contains an empty or dot segment';
    if (segment.includes('**') && segment !== '**') return '** must be a whole segment';
  }
  return null;
}

/** Iterative wildcard match for one segment: O(n*m) worst case, no regular expression, no backtracking blow-up. */
function matchSegment(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t]) && pattern[p] !== '*') {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/**
 * Ignores case and compatible spellings on purpose: a checkout on macOS or Windows treats `.GitHub/` as
 * `.github/`, so an exact comparison would leave protected files reachable.
 */
export function matchGlob(glob: string, path: string): boolean {
  return matchFolded(foldedGlob(glob), foldName(path).split('/'));
}

const folded = new Map<string, string[]>();

/** The same few lists are matched against every file, and folding is slow, so each pattern is folded once. */
function foldedGlob(glob: string): string[] {
  let segments = folded.get(glob);
  if (!segments) {
    // Patterns come from policies as well, so the memory they may take is bounded.
    if (folded.size >= 2000) folded.clear();
    segments = foldName(glob).split('/');
    folded.set(glob, segments);
  }
  return segments;
}

/** The wildcard match above, one level up: `**` stands for any number of whole segments. */
function matchFolded(pattern: readonly string[], segments: readonly string[]): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < segments.length) {
    if (pattern[p] === '**') {
      star = p++;
      mark = t;
    } else if (p < pattern.length && matchSegment(pattern[p]!, segments[t]!)) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (pattern[p] === '**') p++;
  return p === pattern.length;
}

export function matchesAny(globs: readonly string[], path: string): string | null {
  const segments = foldName(path).split('/');
  return globs.find((glob) => matchFolded(foldedGlob(glob), segments)) ?? null;
}

/**
 * Protection reads a pattern the way people who know .gitignore expect: `migrations` and `*.sql` apply in every
 * folder, and naming a folder covers everything in it. A pattern that protected nothing would give no warning.
 */
export function protectedBy(globs: readonly string[], path: string): string | null {
  const segments = foldName(path).split('/');
  const covers = (glob: string): boolean => {
    const own = foldedGlob(glob);
    const pattern = own.length === 1 ? ['**', ...own] : own;
    return matchFolded(pattern, segments) || matchFolded([...pattern, '**'], segments);
  };
  return globs.find(covers) ?? null;
}

/** Text only. MDX is code, and folders such as docs/ also hold build scripts and site settings. */
const DOC_PATHS = ['**/*.md', '**/*.rst', '**/*.adoc', '**/docs/**/*.txt', '**/doc/**/*.txt'];
export const TEST_PATHS = [
  '**/test/**',
  '**/tests/**',
  '**/__tests__/**',
  '**/spec/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/*_test.*',
  '**/test_*.py',
];

export const isDocPath = (path: string): boolean => matchesAny(DOC_PATHS, path) !== null;
export const isTestPath = (path: string): boolean => matchesAny(TEST_PATHS, path) !== null;
