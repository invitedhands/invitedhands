import { isScalar, type Pair, parseDocument, visit } from 'yaml';

/**
 * Reads YAML that strangers wrote, as plain data: no tags, no anchors, no merged maps, no name twice. The caller limits
 * the size first.
 */

type YamlResult = { ok: true; value: unknown } | { ok: false; problems: string[] };

/** More than anybody writes by hand. Turning each one into data takes time, also when the result is refused. */
const MAX_ENTRIES = 2000;

export function readYaml(text: string): YamlResult {
  try {
    const doc = parseDocument(text, {
      version: '1.2',
      schema: 'core',
      strict: true,
      // The library compares every name with every other one. `nameProblem` does the same with one look at each.
      uniqueKeys: false,
      customTags: [],
      merge: false,
      resolveKnownTags: false,
      prettyErrors: false,
    });
    const problems = [...doc.errors, ...doc.warnings].map(({ message }) =>
      message.split('\n')[0]!.slice(0, 200),
    );
    if (problems.length > 0) return { ok: false, problems };
    let entries = 0;
    let problem: string | null = null;
    const count = (added: number): symbol | undefined => {
      entries += added;
      if (entries > MAX_ENTRIES) problem ??= `more than ${MAX_ENTRIES} entries`;
      return problem === null ? undefined : visit.BREAK;
    };
    visit(doc, {
      Map: (_, { items }) => {
        problem ??= nameProblem(items);
        return count(items.length);
      },
      Seq: (_, { items }) => count(items.length),
    });
    if (problem !== null) return { ok: false, problems: [problem] };
    // Anchors and aliases have no use here and are the classic expansion attack.
    return { ok: true, value: doc.toJS({ maxAliasCount: 0 }) };
  } catch (error) {
    return { ok: false, problems: [String((error as Error).message).slice(0, 200)] };
  }
}

/** Compares names as they end up in the data: there `1` and `"1"` are the same, and the last one would win. */
function nameProblem(items: readonly Pair[]): string | null {
  const seen = new Set<string>();
  for (const { key } of items) {
    if (key !== null && !isScalar(key)) return 'a name is a list or a map';
    const name = String(key?.value ?? '');
    if (seen.has(name)) return `the name "${name.slice(0, 80)}" appears twice`;
    seen.add(name);
  }
  return null;
}
