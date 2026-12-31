import type { AgentAdapter } from '../../../src/contracts.ts';
import { loginKind, type Report } from './page.ts';

export type Asked = Pick<Report, 'version' | 'login'>;

/** Which Claude Code is here, and with which kind of login. The real one works only with a plan, which has no bill. */
export async function ask(
  adapter: Pick<AgentAdapter, 'detect' | 'authStatus'>,
  real: boolean,
): Promise<Asked> {
  const { version, problems } = await adapter.detect();
  if (version === null || problems.length > 0) throw new Error(problems[0] ?? 'Claude Code is not installed');
  const login = await adapter.authStatus();
  if (real && login.state !== 'signed_in') throw new Error('Claude Code is not signed in');
  if (real && login.method !== 'plan')
    throw new Error(`Claude Code would use ${loginKind(login)}, and that could cost real money`);
  return { version, login };
}
