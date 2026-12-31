/**
 * Agents we can recognise. During onboarding we only look for a file of that name: nothing is run, and no
 * settings, sessions or credentials are opened.
 */
export const KNOWN_AGENTS = [
  { id: 'claude-code', name: 'Claude Code', executable: 'claude' },
  { id: 'codex', name: 'Codex CLI', executable: 'codex' },
  { id: 'opencode', name: 'OpenCode', executable: 'opencode' },
] as const;
