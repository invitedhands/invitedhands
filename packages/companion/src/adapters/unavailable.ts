import { PRODUCT } from '@invitedhands/protocol';
import { ADAPTER_CONTRACT_VERSION, type AgentAdapter } from '../contracts.ts';
import { detectExecutable } from './executable.ts';

/**
 * Tools we recognise but do not start, because we could not establish that they can work without a shell. Offering
 * them anyway would let repository text run commands on the person's computer.
 */
function createUnavailableAdapter(tool: {
  id: string;
  display_name: string;
  provider: string;
  executable: string;
  reason: string;
  terms_url: string;
  test_executable?: string;
}): AgentAdapter {
  return {
    contract_version: ADAPTER_CONTRACT_VERSION,
    id: tool.id,
    display_name: tool.display_name,
    provider: tool.test_executable === undefined ? tool.provider : 'simulated',
    support: {
      attended: 'disabled',
      unattended: 'disabled',
      limits: `${tool.display_name} cannot work here yet. ${tool.reason} To ask for it, or to see whether somebody did: ${PRODUCT.home}/issues`,
      metering: 'none',
      spend_stop: 'time_only',
      allowance_readable: false,
      terms_url: tool.terms_url,
      terms_checked: '2026-12-28',
    },
    detect: () =>
      detectExecutable(
        { name: tool.executable, minimum: [0, 0, 0], help: [], required_flags: [] },
        tool.test_executable,
      ),
    authStatus: async () => ({ state: 'unknown', method: 'unknown' }),
    start: () => ({
      result: Promise.resolve({
        outcome: 'failed',
        structured: null,
        usage: { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' },
        model: null,
        duration_ms: 0,
        error: `${tool.display_name} is switched off`,
      }),
      cancel: async () => undefined,
    }),
  };
}

export const createCodexAdapter = (test_executable?: string): AgentAdapter =>
  createUnavailableAdapter({
    id: 'codex',
    display_name: 'Codex CLI',
    provider: 'openai',
    executable: 'codex',
    reason:
      'With its shell removed it has no way to read files, and it is not documented whether its remaining edit tool stays inside the workspace.',
    terms_url: 'https://openai.com/policies/terms-of-use/',
    ...(test_executable === undefined ? {} : { test_executable }),
  });

export const createOpenCodeAdapter = (test_executable?: string): AgentAdapter =>
  createUnavailableAdapter({
    id: 'opencode',
    display_name: 'OpenCode',
    provider: 'opencode',
    executable: 'opencode',
    reason:
      'It allows every tool by default, and there is no documented way to give one run its own rules that the repository cannot loosen.',
    terms_url: 'https://opencode.ai/docs/providers',
    ...(test_executable === undefined ? {} : { test_executable }),
  });
