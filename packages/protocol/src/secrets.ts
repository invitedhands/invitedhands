/** High-precision token shapes only. A scanner that cries wolf would be turned off. */
const SECRETS: readonly [string, RegExp][] = [
  ['private key block', /-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI key', /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/],
  ['Google API key', /\bAIza[A-Za-z0-9_-]{35}\b/],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{34}\b/],
  ['Slack token', /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\b[rs]k_live_[A-Za-z0-9]{16,}/],
  ['SendGrid key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['PyPI token', /\bpypi-AgE[A-Za-z0-9_-]{50,}/],
  // The lookbehind makes each run of token characters count once. Without it the time grows with its square.
  ['JSON web token', /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  [
    'password in a URL',
    // Placeholders such as user:password@ or user:${TOKEN}@ are documentation, not leaks.
    /\b(?:https?|ftp|ssh|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s/:@]{1,100}:(?!(?:pass(?:word|wd)?|pwd|secret|token|changeme|x+|\*+|\.+)@)(?![<{$%[])[^\s/@]{4,200}@/i,
  ],
];

export function findSecrets(text: string): string[] {
  return SECRETS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

const KEY_START = SECRETS[0]![1];
const KEY_END = /-----END (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----/;
/** Long runs of the letters a key is written in, with what stands between its lines, also in quoted text. */
const KEY_BODY =
  /(?:(?:\s|\\[nr]|["'`,>|])*[A-Za-z0-9+/_-]{16,}={0,2})*(?:(?:\s|\\[nr]|["'`,>|])*[A-Za-z0-9+/]{1,15}={1,2})?/y;

/** Long, and with capitals, small letters and digits: likely a line of a key when one of its two marks is near. */
const withoutRuns = (text: string): string =>
  text.replace(/[A-Za-z0-9+/]{24,}={0,2}/g, (run) =>
    /[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run) ? '[removed]' : run,
  );

/**
 * Without its first line nothing recognises the rest of a key, so all of it goes at once. When one of the two marks is
 * missing, nobody knows where the key ends or begins, and what looks like it goes on that whole side.
 */
function withoutKeys(text: string): string {
  let kept = '';
  let rest = text;
  let ends = true;
  for (let start = KEY_START.exec(rest); start; start = KEY_START.exec(rest)) {
    kept += `${rest.slice(0, start.index)}[removed: private key block]`;
    rest = rest.slice(start.index + start[0].length);
    const end: RegExpExecArray | null = ends ? KEY_END.exec(rest) : null;
    if (end) rest = rest.slice(end.index + end[0].length);
    else {
      KEY_BODY.lastIndex = 0;
      rest = rest.slice(KEY_BODY.exec(rest)![0].length);
      // Once is enough, or a text full of first lines would take very long.
      if (ends) rest = withoutRuns(rest);
      ends = false;
    }
  }
  const all = kept + rest;
  const alone = [...all.matchAll(new RegExp(KEY_END, 'g'))].at(-1);
  return alone ? withoutRuns(all.slice(0, alone.index)) + all.slice(alone.index) : all;
}

/** Doing it twice changes nothing more. Signed text is checked that way when it is opened again. */
export function redactSecrets(text: string): string {
  // Taking one out can bring a word boundary next to another. Each round removes at least one, so this ends.
  let before: string;
  let rest = text;
  do {
    before = rest;
    rest = withoutKeys(rest);
    for (const [name, pattern] of SECRETS)
      rest = rest.replace(new RegExp(pattern, `${pattern.flags}g`), `[removed: ${name}]`);
  } while (rest !== before);
  return rest;
}
