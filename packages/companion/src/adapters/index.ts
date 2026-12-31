import type { AgentAdapter } from '../contracts.ts';
import { createClaudeCodeAdapter } from './claude-code.ts';
import { createCodexAdapter, createOpenCodeAdapter } from './unavailable.ts';

export { createClaudeCodeAdapter } from './claude-code.ts';
export { claudeArguments, claudeTools } from './claude-start.ts';
export { createSimulatedAdapter, type SimulatedScript } from './simulated.ts';
export { createCodexAdapter, createOpenCodeAdapter } from './unavailable.ts';

/** Every adapter offered to a person. The simulated one is left out: it is for demos and tests only. */
export function builtInAdapters(): AgentAdapter[] {
  const adapters = [createClaudeCodeAdapter(), createCodexAdapter(), createOpenCodeAdapter()];
  standard.add(adapters[0]!);
  return adapters;
}

const standard = new WeakSet<AgentAdapter>();

/** True only for an adapter built here with its published settings, not for a copy, a stand-in or a plug-in. */
export const isStandardAdapter = (adapter: AgentAdapter): boolean => standard.has(adapter);
