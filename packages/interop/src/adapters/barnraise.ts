import { PRODUCT } from '@invitedhands/protocol';
import type { Interpretation, SourceAdapter } from '../contract.ts';
import { textProblem } from '../text.ts';

/** Barnraise (github.com/NEXXTVENT/barnraise): a GitHub App that hands out issues carrying its label. */

const FILE = '.github/barnraise.yml';

function interpret(text: string): Interpretation {
  const problem = textProblem(text, 16 * 1024);
  if (problem)
    return { kind: 'forbids', reason: `${FILE} ${problem}. Correct it, or delete it if you left Barnraise.` };
  // Their reader accepts flat "key: value" lines and skips the rest, so there is no such thing as a syntax error.
  // The whole word is read: a part of a number would be another limit, and `0000001` would be none.
  const values = text
    .split(/\r?\n/)
    .flatMap((line) => /^\s*max_open_prs\s*:\s*['"]?(\d[^\s'"#]*)/.exec(line)?.[1] ?? []);
  const last = values.at(-1) ?? '0';
  if (!/^0*\d{1,6}$/.test(last))
    return { kind: 'forbids', reason: `${FILE} has a max_open_prs that is not a usable number. Correct it.` };
  const cap = Number(last);
  return {
    kind: 'restricts',
    // Their app ignores a cap of 0, so 0 is not a ban.
    limits: cap > 0 ? { max_active: cap } : {},
    conditions: [],
    invites: `${FILE} configures the Barnraise app, which hands out its tasks itself. See how to help there: ${PRODUCT.bin} discover --elsewhere`,
  };
}

export const barnraise: SourceAdapter = {
  id: 'barnraise',
  repo_files: [FILE],
  interpretRepository(files) {
    const text = files[FILE] ?? null;
    return text === null ? { kind: 'absent' } : interpret(text);
  },
  // The app records claims in its own database, so a labelled issue may be taken without any public sign.
  async reservation(_ctx, target) {
    if (!target.labels.some((label) => label.toLowerCase() === 'barnraise')) return { state: 'free' };
    return {
      state: 'unknown',
      on_platform: true,
      reason: 'Barnraise does not publish who has claimed an issue',
    };
  },
};
