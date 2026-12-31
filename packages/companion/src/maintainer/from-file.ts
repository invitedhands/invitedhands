import { DEFAULT_CHECK_LABEL, DEFAULT_PLAN_LABEL } from '@invitedhands/protocol';
import { parse } from 'yaml';
import { type Entry, infoOf, type PolicyDraft, SETTING_NAMES, type Setting } from '../draft/index.ts';

/** Reads a valid policy file back into a draft, so that a maintainer can go on from it. */

function valueAt(data: unknown, setting: Setting): unknown {
  let value = data;
  for (const part of setting.split('.')) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** These are on as soon as they stand in the file, also when nothing stands below them. */
const ON_WHEN_NAMED = [
  ['checks', DEFAULT_CHECK_LABEL],
  ['plans', DEFAULT_PLAN_LABEL],
] as const;

/** `known` keeps the reason and the source of values that did not change. */
export function draftOf(text: string, known: PolicyDraft = {}): PolicyDraft {
  const data: unknown = parse(text, { version: '1.2', schema: 'core', maxAliasCount: 0 });
  const draft: { [S in Setting]?: Entry[] } = {};
  const written = new Map<Setting, unknown>(
    SETTING_NAMES.map((setting) => [setting, valueAt(data, setting)]),
  );
  for (const [group, label] of ON_WHEN_NAMED)
    if ((data as Record<string, unknown>)[group] && written.get(`${group}.eligible_labels`) === undefined)
      written.set(`${group}.eligible_labels`, [label]);
  for (const [setting, value] of written) {
    if (value === undefined || value === null) continue;
    const values = Array.isArray(value)
      ? value.map(String)
      : infoOf(setting).form === 'lines'
        ? String(value).trimEnd().split('\n')
        : [String(value)];
    if (values.length === 0) continue;
    draft[setting] = values.map(
      (item) =>
        known[setting]?.find((entry) => entry.value === item) ?? {
          ...{ value: item, by: 'maintainer', reason: null, source: null },
        },
    );
  }
  return draft;
}
