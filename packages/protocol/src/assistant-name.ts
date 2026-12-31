import type { Predicate } from './attestation.ts';

/** Programs we know. A volunteer could give their own any name, such as "Read and approved by a person". */
const ASSISTANTS = new Set(['claude-code', 'codex', 'opencode', 'cursor', 'copilot', 'gemini-cli']);
/** One word that begins with a family of models and carries a number, such as `claude-opus-5-6` or `gpt-5-codex`. */
const MODEL =
  /^(?=.{2,40}$)(?=\D*\d)(?:claude|gpt|codex|o\d|gemini|gemma|grok|llama|qwen|deepseek|mistral|devstral|codestral|kimi|glm|minimax)[a-z0-9.-]*$/;

export const UNKNOWN_ASSISTANT = 'AI assistant';

export const modelName = (model: string): string | null => (MODEL.test(model) ? model : null);

/**
 * The program and the model that a volunteer says wrote the change. Both stand in the first line of the pull request
 * and in the commit, so only names that we know get there. The evidence has what was reported, word for word.
 */
export function assistantName({ adapter, model }: Pick<Predicate['agent'], 'adapter' | 'model'>): string {
  const program = ASSISTANTS.has(adapter) ? adapter : UNKNOWN_ASSISTANT;
  const version = modelName(model);
  return version ? `${program} (${version})` : program;
}

/**
 * Too short for a claim, and without a character that means something to a program. GitHub makes a link of `gh-12` and
 * of `www.example.org`.
 */
const PLAIN_PROGRAM = /^(?!gh-\d)[a-z][a-z0-9]{1,15}(?:-[a-z0-9]{1,15})?$/;
const PLAIN_MODEL = /^(?!.*\bgh-\d|.*\bwww\.)(?=\D*\d)[a-z][a-z0-9.-]{1,39}$/;

/**
 * Whether another version of `assistantName` may have given this name. A newer one knows more programs and models, and
 * projects keep one version of our check for years.
 */
export function mayBeNamed(
  name: string,
  { adapter, model }: Pick<Predicate['agent'], 'adapter' | 'model'>,
): boolean {
  const programs = [UNKNOWN_ASSISTANT, ...(PLAIN_PROGRAM.test(adapter) ? [adapter] : [])];
  const versions = ['', ...(PLAIN_MODEL.test(model) ? [` (${model})`] : [])];
  return programs.some((program) => versions.some((version) => name === program + version));
}
