/** The script of the plugin that runs when a conversation begins. It is plain JavaScript, so its types are here. */

export const SCRIPT = new URL('../../../plugins/claude-code/scripts/at-start.mjs', import.meta.url);

interface Surroundings {
  env: Record<string, string | undefined>;
  platform: string;
  home: string;
  cwd?: string;
  now: number;
}
interface Script {
  lineFor: (facts: Surroundings) => string | null;
  answerTo: (event: object, facts: Surroundings) => { systemMessage: string } | null;
}
export const { lineFor, answerTo } = (await import(SCRIPT.href)) as Script;
export const { trustedHome } = (await import(new URL('files.mjs', SCRIPT).href)) as {
  trustedHome: (home: string, account: string | null) => string;
};
