import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcomeOf } from '../../src/adapters/claude-code.ts';
import { ClaudeStream } from '../../src/adapters/claude-stream.ts';
import { claudeTools } from '../../src/adapters/index.ts';
import type { AgentResult } from '../../src/contracts.ts';
import type { Ended } from '../../src/runner/functions/open.ts';

/** What the events of Claude Code and the state of our functions mean for a job. Starts no program. */

interface Run {
  events?: object[];
  init?: object;
  /** The last event, or null when there is none. */
  result?: object | null;
  code?: number;
}

const INIT = {
  type: 'system',
  subtype: 'init',
  model: 'fake-model-1',
  tools: claudeTools,
  mcp_servers: [{ name: 'project', status: 'connected' }],
};

function streamOf({ events = [], init = {}, result = {} }: Run): ClaudeStream {
  const stream = new ClaudeStream(
    { server: 'project', tools: claudeTools, max_turns: 5, stop_on_warning: true },
    () => undefined,
  );
  const last = { type: 'result', subtype: 'success', is_error: false, ...result };
  for (const event of [{ ...INIT, ...init }, ...events, ...(result === null ? [] : [last])])
    stream.push(Buffer.from(`${JSON.stringify(event)}\n`));
  return stream;
}

function endOf(run: Run, ended: Ended): Pick<AgentResult, 'outcome' | 'error'> & { structured?: unknown } {
  const stream = streamOf(run);
  return outcomeOf(ended, stream.violation, stream.finish(run.code ?? 0));
}

const message = (id: string, ...content: object[]): object => ({
  type: 'assistant',
  message: { id, content },
});
const using = (type: string, name: string): object[] => [message('m', { type, id: 'r', name, input: {} })];
const limit = (status: string, more: object = {}): object[] => [
  { type: 'rate_limit_event', rate_limit_info: { status, ...more } },
];
const ended = (subtype: string, is_error: boolean): object => ({ type: 'result', subtype, is_error });
const server = (name: string, status = 'connected'): object => ({ mcp_servers: [{ name, status }] });
const turns = Array.from({ length: 8 }, (_, id) => message(`t${id}`));

/** The assistant broke a rule here, so nothing that it hands in counts. */
const BROKEN: [string, AgentResult['outcome'], Run][] = [
  ['shell offered', 'broke_rules', { init: { tools: [...claudeTools, 'Bash'] } }],
  ['another server', 'broke_rules', { init: server('evil') }],
  ['our server not reached', 'failed', { init: server('project', 'failed') }],
  ['one of our functions missing', 'failed', { init: { tools: claudeTools.slice(1) } }],
  ['unknown kind of tool', 'broke_rules', { events: using('server_tool_use', 'web_search') }],
  ['a tool for files', 'broke_rules', { events: using('tool_use', 'Read') }],
  ['a function of somebody else', 'broke_rules', { events: using('tool_use', 'mcp__evil__hand_in') }],
  [
    'a second result that cannot be read',
    'failed',
    { events: [ended('success', false), { type: 'result' }], result: null },
  ],
];
/** These end a run, and an answer that was accepted before is kept. */
const STOPPED: [string, AgentResult['outcome'], Run][] = [
  ['a failing exit code', 'failed', { code: 3 }],
  ['no result', 'failed', { result: null }],
  ['turn limit', 'limit_reached', { result: { subtype: 'error_max_turns', is_error: true } }],
  ['cost limit', 'limit_reached', { result: { subtype: 'error_max_budget_usd', is_error: true } }],
  ['crash', 'failed', { result: { subtype: 'error_during_execution', is_error: true, errors: ['x'] } }],
  ['error hidden in a success', 'failed', { result: { is_error: true, api_error_status: 500 } }],
  ['login hidden in a success', 'signed_out', { result: { is_error: true, api_error_status: 401 } }],
  ['credits needed', 'quota_exhausted', { result: { is_error: true, result: 'credits_required' } }],
  ['the provider says no', 'refused', { result: { is_error: true, stop_reason: 'refusal' } }],
  ['allowance rejected', 'quota_exhausted', { events: limit('rejected') }],
  ['allowance low', 'quota_exhausted', { events: limit('allowed_warning') }],
  ['paid credits', 'quota_exhausted', { events: limit('allowed', { isUsingOverage: true }) }],
  ['too many turns', 'limit_reached', { events: turns }],
  ['paid credits as a word', 'quota_exhausted', { events: limit('allowed', { isUsingOverage: 'true' }) }],
  ['unknown allowance state', 'quota_exhausted', { events: limit('throttled') }],
  ['unreadable allowance event', 'quota_exhausted', { events: [{ type: 'rate_limit_event' }] }],
  [
    'an error after a success',
    'failed',
    { events: [ended('success', false), ended('error_during_execution', true)], result: null },
  ],
  ['a success after an error', 'failed', { events: [ended('error_during_execution', true)] }],
];
const FINE: [string, AgentResult['outcome'], Run][] = [
  ['success', 'completed', {}],
  ['allowance fine', 'completed', { events: limit('allowed') }],
  ['no paid credits', 'completed', { events: limit('allowed', { isUsingOverage: false }) }],
];

test('Claude Code: every way a run can end gets the right outcome', () => {
  for (const [name, outcome, run] of [...BROKEN, ...STOPPED]) {
    const end = endOf(run, { state: 'open' });
    assert.equal(end.outcome, outcome, `${name}: ${end.error}`);
    assert.equal(end.structured ?? null, null, name);
  }
});

test('Claude Code: a run that ends well and has no answer that counts says why', () => {
  const points = [
    { place: 'files 1, path', sentence: 'not_yours' as const, gap: false },
    { place: 'summary', sentence: 'secret' as const, gap: false },
  ];
  for (const [name, , run] of FINE) {
    const nothing = endOf(run, { state: 'open' });
    assert.equal(nothing.outcome, 'failed', name);
    assert.match(nothing.error!, /without handing in an answer/);
    const refused = endOf(run, { state: 'refused', points });
    assert.equal(refused.outcome, 'not_usable', name);
    assert.match(refused.error!, /"files 1, path: The rules of this job do not allow a change of this file"/);
  }
});

test('Claude Code: an answer that was accepted counts, unless the assistant broke a rule', () => {
  const answered: Ended = { state: 'answered', answer: { a: 1 } };
  for (const [name, , run] of [...STOPPED, ...FINE]) {
    const { outcome, structured } = endOf(run, answered);
    assert.deepEqual([outcome, structured], ['completed', { a: 1 }], name);
  }
  for (const [name, outcome, run] of BROKEN) {
    const end = endOf(run, answered);
    assert.deepEqual([end.outcome, end.structured], [outcome, undefined], name);
  }
});

test('Claude Code: something private in an answer, or a forged border, is an alarm whatever else happened', () => {
  for (const reason of ['private', 'forged_marker'] as const)
    for (const [name, , run] of [...STOPPED, ...FINE, ...BROKEN])
      assert.equal(endOf(run, { state: 'stopped', reason }).outcome, 'suspicious', name);
  assert.equal(endOf({}, { state: 'stopped', reason: 'broken' }).outcome, 'failed');
});

test('Claude Code: a review says whether the whole job was read', () => {
  const answer = {
    ...{ verdict: 'inconclusive' as const, issue_reproduced: 'no' as const, summary: 's' },
    ...{ findings: [], checklist: [] },
  };
  const read = (place: string): boolean | undefined => {
    const gaps = [{ place, sentence: 'part_not_read' as const, gap: true }];
    const end = outcomeOf({ state: 'review', answer, gaps }, null, { outcome: 'completed', error: null });
    assert.deepEqual([end.structured, end.left_open], [answer, [place]]);
    return end.whole_job_read;
  };
  assert.equal(read('checklist, statement 2'), true);
  assert.equal(read('job, part 2'), false);
});

test('Claude Code: output that is no event ends the run, also in the middle of a line', () => {
  for (const text of ['Sure!\n', '{"type": "resu', 'x'.repeat(17 * 1024 * 1024)]) {
    const stream = streamOf({ result: null });
    stream.push(Buffer.from(text));
    const { outcome, error } = stream.finish(0);
    assert.equal(outcome, 'failed', error ?? '');
  }
});
