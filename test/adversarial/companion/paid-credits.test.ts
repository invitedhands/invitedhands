import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeStream } from '../../../packages/companion/src/adapters/claude-stream.ts';
import { claudeTools } from '../../../packages/companion/src/adapters/index.ts';

/**
 * Whoever switched on paid credits at their provider is not cut off when their plan is used up: the work goes on and
 * costs money. Events are made up. `isUsingOverage` stands in the installed Claude Code 2.1.358, but not in its
 * documentation, and nobody of us has seen a real event with it.
 */

const INIT = {
  type: 'system',
  subtype: 'init',
  tools: claudeTools,
  mcp_servers: [{ name: 'project', status: 'connected' }],
};

/** What a run comes to in which the provider says this about the allowance. */
function outcomeWith(rate_limit_info: object, stop_on_warning = true): string {
  let stops = 0;
  const stream = new ClaudeStream(
    { server: 'project', tools: claudeTools, max_turns: 5, stop_on_warning },
    () => stops++,
  );
  const last = { type: 'result', subtype: 'success', is_error: false };
  for (const event of [INIT, { type: 'rate_limit_event', rate_limit_info }, last])
    stream.push(Buffer.from(`${JSON.stringify(event)}\n`));
  const { outcome } = stream.finish(0);
  assert.equal(stops, outcome === 'completed' ? 0 : 1);
  return outcome;
}

test('a plan with something left goes on, also when paid credits are switched on', () => {
  assert.equal(outcomeWith({ status: 'allowed' }), 'completed');
  assert.equal(outcomeWith({ status: 'allowed', isUsingOverage: false }), 'completed');
});

test('a warning ends the run before paid credits are used', () => {
  assert.equal(outcomeWith({ status: 'allowed_warning', overageEnabled: true }, false), 'quota_exhausted');
});

test('a run ends as soon as it uses paid credits, whatever the person chose about warnings', () => {
  for (const stops of [true, false])
    assert.equal(outcomeWith({ status: 'allowed', isUsingOverage: true }, stops), 'quota_exhausted');
});
