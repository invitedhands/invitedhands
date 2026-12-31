/**
 * From a project to its policy file:
 *
 * 1. `survey(folder)` reads the project.
 * 2. By hand: `manualDefaults(survey)`. With the maintainer's own agent: give it `draftPrompt(survey)`, take back JSON in
 *    the form of `DRAFT_JSON_SCHEMA`, and pass it to `checkDraft(answer, folder)`. `withDefaults` fills what it left open.
 *    `foundDecisions(survey, draft)` has what only the maintainer can decide by hand. `checkDraft` includes it.
 * 3. Show the entries, decisions and questions. `accept` applies a decision, `withSetting` any other answer.
 *    After a change to the commands, `withProtectedScripts(draft, folder)` protects the scripts behind them. When the
 *    project shall run its own tests, `withWorkflowFiles(draft, survey.workflow_files)` protects what its workflows run.
 * 4. If `imageToResolve(draft)` names an image, ask before `resolveImage(name, fetch)`, then `withImage(draft, result)`.
 * 5. `openPoints(draft)` says what is still missing, and `policyFile(draft)` writes the file.
 *
 * For the help with the Cyber Resilience Act, `needs(folder, online)` says what is there, and `cra-texts.ts` has the
 * texts of what a maintainer can add. `componentsWorkflow(folder)` is for those who sell their project.
 */
export { withProtectedScripts, withWorkflowFiles } from './behind.ts';
export { checkDraft } from './check.ts';
export { commandProblem } from './commands.ts';
export {
  CRA_ISSUES,
  type CraHelp,
  fileLink,
  OFFERED_ISSUES,
  privateReports,
  RULES_NOTE,
  rulesProblem,
  rulesText,
  type Support,
  securityLinks,
  securityText,
  supportText,
} from './cra-texts.ts';
export { componentsWorkflow } from './cra-workflow.ts';
export { manualDefaults } from './defaults.ts';
export {
  accept,
  imageToResolve,
  openPoints,
  toPolicy,
  withDefaults,
  withImage,
  withSetting,
} from './edit.ts';
export { policyFile } from './file.ts';
export { imageName, resolveImage } from './image.ts';
export {
  type FoundNeed,
  forManufacturer,
  NEEDS,
  type Need,
  needPage,
  needs,
  type OnGitHub,
} from './needs.ts';
export { ProjectCommands } from './project.ts';
export { DRAFT_JSON_SCHEMA, DraftSchema, draftPrompt } from './prompt.ts';
export { defaultOf, infoOf, PROPOSABLE, SETTING_NAMES, type Setting } from './settings.ts';
export { survey } from './survey.ts';
export type * from './types.ts';
export { foundDecisions } from './written-policy.ts';
