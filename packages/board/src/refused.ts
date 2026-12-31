import type { PullProblem, PullProblemCode } from '@invitedhands/interop';
import type { Reason, ReasonCode } from '@invitedhands/protocol';

const PULL_REQUESTS: Record<PullProblemCode, ReasonCode> = {
  not_public: 'project_not_public',
  archived: 'project_closed',
  not_open: 'closed',
  no_changes: 'pull_request_empty',
  too_many_files: 'pull_request_too_large',
  file_too_large: 'pull_request_too_large',
  long_line: 'pull_request_too_large',
  too_many_edits: 'pull_request_too_large',
  too_many_lines: 'pull_request_too_large',
  change_too_large: 'pull_request_too_large',
  protected_path: 'pull_request_protected',
  unsafe_path: 'pull_request_odd_file',
  submodule: 'pull_request_odd_file',
  symlink: 'pull_request_odd_file',
  unknown_file_type: 'pull_request_odd_file',
  permissions: 'pull_request_odd_file',
  not_text: 'pull_request_odd_file',
  git_lfs: 'pull_request_odd_file',
  incomplete: 'pull_request_incomplete',
  not_read: 'pull_request_incomplete',
  path_conflict: 'pull_request_incomplete',
};

/** What is wrong with a pull request. The first ones are enough: there can be thousands of files. */
export const reasonsOf = (problems: readonly PullProblem[]): Reason[] =>
  problems
    .slice(0, 5)
    .map(({ code, message }) => ({ code: PULL_REQUESTS[code], message: message.slice(0, 300) }));
