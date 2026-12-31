#!/usr/bin/env node
/**
 * Runs when a conversation begins. Once a month it shows the person one line about what became of their help, and once
 * when the help waits for them. No model reads that line. It reads a few local files and writes one, in which it notes
 * what it has shown: no network, and silence when there is nothing good to say.
 */
import { randomBytes } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { answerWith, folders, isAutomatic, own, readJson, readText, startedDirectly } from './files.mjs';

const NAME = 'InvitedHands';
const DAY = 24 * 60 * 60 * 1000;
/** A job from before is no news any more. */
const NEWS = 60 * DAY;
/** Between two lines that something waits. */
const QUIET = 7 * DAY;
const OWNER = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const REPOSITORY = /^[a-z0-9._-]{1,100}$/i;
const LONGEST = 45;
const END = 'To end this line, say "reminders off".';

const plural = (count, thing) => `${count} ${thing}${count === 1 ? '' : 's'}`;
/** Our own sentences, on one line, without anything a reader cannot see. */
const oneLine = (text) =>
  String(text)
    .replace(/[\p{Cc}\u2028\u2029\p{Default_Ignorable_Code_Point}]+/gu, ' ')
    .slice(0, 400);

/** The month before, such as `2026-12`, and when it began and ended here. */
function lastMonth(now) {
  const day = new Date(now);
  const [start, end] = [-1, 0].map((by) => new Date(day.getFullYear(), day.getMonth() + by, 1));
  const key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`;
  return { key, start: start.getTime(), end: end.getTime() };
}

/** Jobs whose result was sent, with a name that can be shown. */
function sentJobs(file) {
  const jobs = [];
  for (const line of (readText(file) ?? '').split('\n')) {
    if (!line.includes('"uploaded"')) continue;
    try {
      const job = JSON.parse(line);
      if (job.outcome === 'uploaded' && !job.simulated && OWNER.test(job.owner) && REPOSITORY.test(job.name))
        jobs.push(job);
    } catch {
      // Cut off by a power failure, for example.
    }
  }
  return jobs;
}

const nameOf = ({ owner, name }) => {
  const all = `${owner}/${name}`;
  return all.length > LONGEST ? `${all.slice(0, LONGEST - 1)}…` : all;
};

function waitsFor(config, notices) {
  const { alarm } = notices;
  if (alarm?.at)
    return { at: alarm.at, is_urgent: true, text: `${NAME} stopped everything. ${oneLine(alarm.text)}` };
  if (config.paused || !config.schedule?.enabled) return null;
  const { hold, waits } = notices.background ?? {};
  if (hold?.at)
    return {
      at: hold.at,
      text: `${NAME} rests until you say "go on with the volunteer work". ${oneLine(hold.text)}`,
    };
  return waits?.at
    ? { at: waits.at, text: `${NAME} cannot help at the moment. ${oneLine(waits.text)}` }
    : null;
}

/** What is good to hear, or null. */
function thanks(state, notices, told, now) {
  const month = lastMonth(now);
  if (told.month === month.key || notices.month_told === month.key) return null;
  const jobs = sentJobs(path.join(state, 'history.jsonl'));
  const helped = new Set(
    jobs
      .filter(({ at }) => at >= month.start && at < month.end)
      .map(({ owner, name }) => `${owner}/${name}`.toLowerCase()),
  ).size;
  const merged = new Map();
  for (const job of jobs) {
    const became = own(notices.became, job.task_id);
    if (became?.state === 'merged' && became.at > (told.month_at ?? 0) && now - job.at < NEWS)
      merged.set(job.task_id, job);
  }
  const [first] = merged.values();
  const did = first?.role === 'implementer' ? 'wrote' : 'checked';
  const more =
    merged.size > 2
      ? ` ${merged.size - 1} others were merged as well.`
      : merged.size === 2
        ? ' Another one was merged as well.'
        : '';
  if (helped === 0 && !first) return null;
  const part = helped === 0 ? `a change that your computer ${did}` : `A change that it ${did}`;
  return {
    month: month.key,
    text: [
      `${NAME}: ${helped === 0 ? '' : `last month your computer helped ${plural(helped, 'project')}. `}`,
      first ? `${part} is part of ${nameOf(first)} now.${more} ` : '',
      `Thank you. ${END}`,
    ].join(''),
  };
}

/** The line, or null. What was shown is noted first, because a line that comes back each time is worse than none. */
export function lineFor({ env, platform, home, cwd, now }) {
  // With `claude -p` nobody reads it.
  if (isAutomatic(env) || env.CLAUDE_CODE_ENTRYPOINT === 'sdk-cli') return null;
  const { config: configFolder, state } = folders(env, platform, home, cwd);
  const config = readJson(path.join(configFolder, 'config.json'));
  const notices = readJson(path.join(state, 'notices.json')) ?? {};
  if (!config || notices.never_ask === true) return null;
  const file = path.join(state, 'said-at-start.json');
  const told = readJson(file) ?? {};
  const waits = waitsFor(config, notices);
  const saidOne = now >= told.waits_at && now - told.waits_at < QUIET;
  const isNews = waits && waits.at !== told.waits && (waits.is_urgent || !saidOne);
  if (isNews && note(file, { ...told, waits: waits.at, waits_at: now })) return `${waits.text} ${END}`;
  if (waits || config.paused !== false) return null;
  const good = thanks(state, notices, told, now);
  return good && note(file, { ...told, month: good.month, month_at: now }) ? good.text : null;
}

function note(file, told) {
  const next = `${file}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(next, `${JSON.stringify({ ...told, version: 1 })}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(next, file);
    return true;
  } catch {
    remove(next);
    return false;
  }
}

/** This comes again with each conversation, so on a full disk one more file would stay each time. */
function remove(file) {
  try {
    rmSync(file, { force: true });
  } catch {
    // Nothing else can be done here.
  }
}

/** What Claude Code shows to the person as an answer to its event `SessionStart`. */
export function answerTo(event, surroundings) {
  if (event.hook_event_name !== 'SessionStart' || event.source !== 'startup') return null;
  const systemMessage = lineFor({ ...surroundings, cwd: event.cwd });
  return systemMessage && { systemMessage };
}

if (startedDirectly(import.meta.url)) answerWith(answerTo);
