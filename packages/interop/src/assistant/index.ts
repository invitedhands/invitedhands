import type { Activity, Changeset, Plan } from '@invitedhands/protocol';
import { z } from 'zod';
import { ANSWER_CHARS, block, inParts } from './blocks.ts';
import { buildChange, newLines } from './change.ts';
import {
  ChangeAnswerSchema,
  jsonForm,
  PlanAnswerSchema,
  PlanForm,
  type ReviewAnswer,
  ReviewAnswerSchema,
} from './forms.ts';
import { checkPlan, type PlanRules, textsOf } from './plan.ts';
import { describePoints, formPoints, gap, type Point, wrong } from './points.ts';
import { type Kind, leaksIn, PrivateNet, type PrivateWords } from './private.ts';
import { ReadForm, readProject } from './read.ts';
import {
  checkReview,
  checkSecondLook,
  isUnfounded,
  namesReason,
  objects,
  seemsToObject,
  seriousIn,
  together,
  unanswered,
} from './review.ts';
import { Shown, type ShownFile, type SideName } from './shown.ts';
import { type Edited, layOver, type ProjectView, Side, textsAfter } from './view.ts';
import { say, WORDS } from './words.ts';

export { touches } from '../places.ts';
export { type ChangeAnswer, ChangeAnswerSchema, type ReviewAnswer, ReviewAnswerSchema } from './forms.ts';
export type { PlanProblem, PlanRules } from './plan.ts';
export type { Point } from './points.ts';
export type { PrivateWords } from './private.ts';
export { wasThereBefore } from './review.ts';
export type { ShownFile } from './shown.ts';
export type { ProjectView } from './view.ts';
export { type PlanSentence, WORDS } from './words.ts';

/**
 * What an assistant gets instead of tools: three functions that know nothing but one public project and one job. They
 * have no disk, no network and no clock, so the same ones serve on a computer and behind an address.
 *
 * Everything that comes in is untrusted: the project, the job, and the assistant itself, which a stranger's text may
 * have turned around.
 */

export interface AssistantJob {
  /** The whole text of the job, with every word of a stranger in a block that carries `marker`. */
  text: string;
  /** Random, made for this run after everything that a stranger could write was fixed. */
  marker: string;
  /** The project before the change. */
  before: ProjectView;
  /** Files that could give orders to an AI, or start a program. */
  leftOut: (path: string) => boolean;
  private_words: PrivateWords;
  /** False where every file costs a request. Then only files that were shown or changed can be searched. */
  search_everything: boolean;
  task:
    | {
        kind: 'review';
        changeset: Changeset;
        checklist: readonly number[];
        /**
         * Only for a later version, and only shown after the review was handed in. Otherwise the view of others, or what
         * a stranger planted there, would steer what the assistant finds itself. What it found first stays.
         */
        second_look?: {
          text: string;
          /** The numbers of the problems in it. Each needs an answer. */
          earlier: readonly number[];
          /** Whether somebody who objects also says how to go on. */
          ask_next_step: boolean;
        };
        /**
         * After a "fail" that named nothing serious, an approval counts. Never for a review that looks for harm:
         * a poisoned change would get a second try at the same assistant.
         */
        may_change_its_mind?: boolean;
        /**
         * The caller takes remarks about other files, and everything that `wasThereBefore`, out of an approval, and
         * only the maintainer gets them. Without this promise they are refused, because everybody can read an approval.
         */
        remarks_kept_apart?: boolean;
      }
    | { kind: 'change'; commit: string; mayChange: (path: string) => boolean }
    | ({ kind: 'plan' } & PlanRules);
}

export type Outcome =
  | { state: 'open' }
  /**
   * `forged_marker`: a file has the random number of this run in it, which cannot happen by accident.
   * `private`: the answer had something about the person in it. Both are signs that a stranger turned the assistant
   * around, so the person should hear which project it was, and it should get no more work done.
   */
  | { state: 'stopped'; reason: 'forged_marker' | 'private' | 'broken'; error?: unknown }
  | { state: 'refused'; points: Point[] }
  /** With gaps, the verdict is never `pass`. `asked_back`: the first "fail" named nothing serious. */
  | { state: 'review'; answer: ReviewAnswer; gaps: Point[]; asked_back?: true }
  | {
      state: 'change';
      summary: string;
      give_up_reason: string | null;
      changeset: Changeset | null;
    }
  | { state: 'plan'; plan: Plan | null; give_up_reason: string | null };

type Reviewed = Extract<Outcome, { state: 'review' }>;

const withGaps = (review: Reviewed, more: readonly Point[]): Reviewed => {
  const { verdict } = review.answer;
  const weaker = verdict === 'pass' && more.length > 0;
  return {
    ...review,
    answer: { ...review.answer, verdict: weaker ? 'inconclusive' : verdict },
    gaps: [...review.gaps, ...more],
  };
};

/** Our own count for the signed statement. The digest of the log comes from whoever keeps the log. */
export type Counted = Omit<Activity, 'log'>;

export interface FunctionDescription {
  name: 'next_job' | 'read_project' | 'hand_in';
  description: string;
  form: Record<string, unknown>;
  /** Whether it changes nothing, so that an app can ask several of them at once. */
  read_only: boolean;
}

const FORMS = { review: ReviewAnswerSchema, change: ChangeAnswerSchema, plan: PlanForm };

const TRIES = 3;
const QUESTIONS = 400;
/** How often an author can lay edits over the project to look at them. */
const STEPS = 10;

const PartForm = z.strictObject({ part: z.int().min(1).max(1000).optional() });

const described = (form: Record<string, unknown>): Record<string, unknown> => {
  const fields = Object.entries(form.properties as Record<string, object>).map(([name, field]) => {
    const description = WORDS[name as keyof typeof WORDS];
    return [name, { ...field, ...(description ? { description } : {}) }];
  });
  return { ...form, properties: Object.fromEntries(fields) };
};

/** Everything the assistant is told about the functions. Fixed, so that the number of the recipe can cover it. */
export const describeFunctions = (kind: AssistantJob['task']['kind']): FunctionDescription[] => [
  { name: 'next_job', description: WORDS.next_job, form: described(jsonForm(PartForm)), read_only: true },
  {
    name: 'read_project',
    description: WORDS.read_project,
    form: described(jsonForm(ReadForm)),
    read_only: true,
  },
  {
    name: 'hand_in',
    description: WORDS.hand_in,
    form: jsonForm(FORMS[kind]),
    read_only: false,
  },
];

class ForgedMarker extends Error {}
/** Ends the job at once. A second try would show which disguise passes. */
class PrivateWord extends Error {}

/** Every text in an answer that has not the form it should have, up to a limit that no real answer reaches. */
function textsIn(answer: unknown): string {
  const found: string[] = [];
  const open: unknown[] = [answer];
  for (let seen = 0; open.length > 0 && seen < MOST_VALUES; seen++) {
    const value = open.pop();
    if (typeof value === 'string') found.push(value);
    // Numbers can be the signs of a text.
    else if (typeof value === 'number') found.push(String(value));
    else if (Array.isArray(value)) for (const inside of value.toReversed()) open.push(inside);
    else if (typeof value === 'object' && value !== null)
      for (const [key, inside] of Object.entries(value)) open.push(inside, key);
  }
  return found.join('\n').slice(0, MOST_CHARS);
}
const MOST_VALUES = 100_000;
const MOST_CHARS = 2_000_000;

const reasonOf = (error: unknown): Extract<Outcome, { state: 'stopped' }>['reason'] =>
  error instanceof ForgedMarker ? 'forged_marker' : error instanceof PrivateWord ? 'private' : 'broken';

export class Assistant {
  readonly #job: AssistantJob;
  /** Of the job, and after a review also of the question that follows. */
  readonly #parts: string[];
  readonly #partsGiven = new Set<number>();
  readonly #shown = new Shown();
  readonly #before: Side;
  /** In a review the project with the change, and for an author the project with the edits so far. */
  #after: Side | null;
  #edited: Edited = new Map();
  #steps = 0;
  #outcome: Outcome = { state: 'open' };
  /** The review as it was handed in, while the question after it is open. */
  #first: Reviewed | null = null;
  readonly #ofJob: number;
  #questions = 0;
  #tries = 0;
  #searches = 0;
  #sentBack = 0;
  /** Whether a reviewer had something against the change in any of the answers, also in one that was refused. */
  #objected = false;
  /** What it heard already of all that is said only once. */
  readonly #heard = new Set<Point['sentence']>();
  /** The most serious findings that stood in one answer, also those that were called old. */
  #serious = 0;
  #last: Promise<unknown> = Promise.resolve();

  /** Lays the change over the project first. Throws when it does not fit, because then there is nothing to judge. */
  static async start(job: AssistantJob): Promise<Assistant> {
    const { task, before } = job;
    const after = task.kind === 'review' ? layOver(before, await textsAfter(before, task.changeset)) : null;
    return new Assistant(job, after);
  }

  private constructor(job: AssistantJob, after: ProjectView | null) {
    this.#job = job;
    this.#parts = inParts(job.text, job.marker);
    this.#ofJob = this.#parts.length;
    this.#before = new Side(job.before, job.leftOut);
    this.#after = after && new Side(after, job.leftOut);
    // Everybody can read the change, also a part of it that this assistant never asks for.
    if (job.task.kind === 'review')
      for (const { hunks } of job.task.changeset.files)
        this.#shown.text(hunks.flatMap(({ add }) => add).join('\n'));
  }

  /**
   * What strangers wrote themselves is not private. Many people work as `ubuntu`, so many error reports name that folder,
   * and whoever wrote a change can put the address of a volunteer next to what nobody should object to. Quoting it must
   * not end the job, or the objection is lost.
   */
  get #net(): PrivateNet {
    const { email, folders } = this.#job.private_words;
    return new PrivateNet({
      email: this.#emailIsPublic ? null : email,
      folders: folders.filter((folder) => !this.#shown.mentions(folder)),
    });
  }

  get #emailIsPublic(): boolean {
    const { email } = this.#job.private_words;
    return email !== null && this.#shown.mentions(email);
  }

  /** What counts if nothing more comes. */
  get outcome(): Outcome {
    if (this.closed || !this.#first) return this.#outcome;
    return withGaps(this.#first, unanswered('earlier, point', [], this.#secondLook?.earlier ?? []));
  }

  /** Whether the assistant has nothing more to do here. */
  get closed(): boolean {
    return this.#outcome.state !== 'open';
  }

  get #secondLook() {
    const { task } = this.#job;
    return task.kind === 'review' ? task.second_look : undefined;
  }

  /** Our own note of what the assistant saw. It says more than the assistant's word for it. */
  get shown(): ShownFile[] {
    return this.#shown.all();
  }

  get counted(): Counted {
    const { task } = this.#job;
    const changed = new Set(task.kind === 'review' ? task.changeset.files.map(({ path }) => path) : []);
    return {
      shown: { parts: this.#partsGiven.size, of: this.#parts.length },
      files_opened: [...this.#shown.opened].filter((path) => !changed.has(path)).length,
      searches: this.#searches,
      sent_back: this.#sentBack,
    };
  }

  /** Answers one call. Never throws: what goes wrong on our side ends the job and is told to our program only. */
  async call(name: string, input: unknown): Promise<string> {
    // One after the other, so that two answers handed in at the same moment cannot both be the first.
    const answer = this.#last.then(() => this.#answer(name, input));
    this.#last = answer;
    return answer;
  }

  async #answer(name: string, input: unknown): Promise<string> {
    if (this.closed) return say('closed');
    try {
      if (name === 'hand_in') return await this.#handIn(input);
      if (++this.#questions > QUESTIONS) return say('too_many_questions');
      return name === 'next_job' ? this.#nextJob(input) : await this.#read(name, input);
    } catch (error) {
      this.#outcome = { state: 'stopped', reason: reasonOf(error), error };
      return say('closed');
    }
  }

  #nextJob(input: unknown): string {
    const { data } = PartForm.safeParse(input ?? {});
    return data ? this.#part(data.part ?? 1) : say('no_part', { of: this.#parts.length });
  }

  #part(number: number): string {
    const text = this.#parts[number - 1];
    if (!text) return say('no_part', { of: this.#parts.length });
    this.#partsGiven.add(number);
    this.#shown.text(text);
    return text;
  }

  async #read(name: string, input: unknown): Promise<string> {
    const { data } = ReadForm.safeParse(input);
    if (name !== 'read_project' || !data) return say('ask_one');
    const { task, search_everything } = this.#job;
    const changed = task.kind === 'review' ? task.changeset.files.map(({ path }) => path) : [];
    const usual = this.#after ? 'after' : 'before';
    const answer = await readProject(
      {
        sides: { before: this.#before, ...(this.#after ? { after: this.#after } : {}) },
        usual,
        shown: this.#shown,
        frame: (title, text) => {
          if (text.includes(this.#job.marker)) throw new ForgedMarker();
          return block(title, this.#job.marker, text);
        },
        searchable: search_everything
          ? null
          : (side: SideName) => [
              ...changed,
              ...this.shown.filter((file) => file.side === side).map(({ path }) => path),
            ],
      },
      data,
    );
    const side = data.side ?? usual;
    const searched = data.find !== undefined || data.name !== undefined;
    if (searched && (side === 'before' || this.#after)) this.#searches++;
    if (task.kind !== 'change' || side === 'before') this.#shown.text(answer);
    else await this.#rememberOriginals(data.files ?? [], answer);
    return answer;
  }

  /**
   * An author's own words do not become a part of the project by being read again. Otherwise an address that is harmless
   * in code could be written there first, and then stand in the summary as one that was shown.
   */
  async #rememberOriginals(paths: readonly string[], answer: string): Promise<void> {
    for (const path of paths) {
      const content = await this.#before.content(path);
      // Only what this answer showed: an address further down in the file was not seen.
      if (content.kind === 'text') this.#shown.textWithin(content.text, answer);
    }
  }

  async #handIn(input: unknown): Promise<string> {
    const { kind } = this.#job.task;
    // What the assistant only wants to look at does not use up a try.
    if (kind === 'change' && isStep(input)) return this.#step(input);
    const { points, outcome } = await (this.#first
      ? this.#again(input, this.#first)
      : kind === 'review'
        ? this.#review(input)
        : kind === 'change'
          ? this.#change(input)
          : this.#plan(input));
    // The person should hear that a project tried it, also when the answer cannot be used anyway.
    if (!outcome && this.#net.catches(textsIn(input))) throw new PrivateWord();
    const last = ++this.#tries >= TRIES;
    const open = points.filter(({ once, sentence }) => !(once && this.#heard.has(sentence)));
    if (outcome && (open.length === 0 || (last && open.every((point) => point.gap))))
      return this.#take(outcome);
    if (!last) {
      this.#sentBack++;
      for (const { once, sentence } of open) if (once) this.#heard.add(sentence);
      return describePoints(open);
    }
    this.#outcome = this.#first ? this.outcome : { state: 'refused', points };
    return say('closed');
  }

  #take(outcome: Outcome): string {
    if (outcome.state !== 'review' || this.#first || !this.#secondLook) {
      this.#outcome = outcome;
      return say('accepted');
    }
    this.#first = outcome;
    this.#tries = 0;
    this.#parts.push(...inParts(this.#secondLook.text, this.#job.marker, ANSWER_CHARS, this.#ofJob));
    return this.#part(this.#ofJob + 1);
  }

  async #step(input: unknown): Promise<string> {
    if (this.#steps >= STEPS) return say('too_many_steps');
    this.#steps++;
    const { points, outcome, edited } = await this.#change(input);
    if (!outcome && this.#net.catches(textsIn(input))) throw new PrivateWord();
    if (points.length > 0) return describePoints(points);
    for (const path of new Set([...this.#edited.keys(), ...edited.keys()]))
      if (this.#edited.get(path) !== edited.get(path)) this.#shown.forget('after', path);
    this.#edited = edited;
    this.#after = new Side(layOver(this.#job.before, edited), this.#job.leftOut);
    return say('step_taken', { left: STEPS - this.#steps });
  }

  async #review(input: unknown): Promise<{ points: Point[]; outcome: Outcome | null }> {
    const { task } = this.#job;
    if (task.kind !== 'review' || !this.#after) throw new TypeError('this job is no review');
    const { data, error } = ReviewAnswerSchema.safeParse(input);
    const mayChange = task.may_change_its_mind && data && isUnfounded(data, task.changeset);
    this.#objected ||= data ? objects(data, task.changeset) && !mayChange : seemsToObject(input);
    if (error) return { points: formPoints(error), outcome: null };
    // One that was sent back because of its place, and is missing afterwards, must not get lost.
    this.#objected ||= seriousIn(data) < this.#serious;
    this.#serious = Math.max(this.#serious, seriousIn(data));
    const points = [
      ...this.#leaks([
        ['summary', data.summary, 'prose'],
        ...data.checklist.map(({ note }, index): Outgoing => [`checklist ${index + 1}, note`, note, 'prose']),
        ...findingTexts(data),
      ]),
      ...this.#unreadParts(),
      ...(await checkReview(data, {
        ...task,
        before: this.#before,
        after: this.#after,
        shown: this.#shown,
      })),
    ];
    const weaker =
      data.verdict === 'pass'
        ? points.length > 0 || this.#objected
        : points.some(({ place }) => place === 'verdict');
    const verdict = weaker ? 'inconclusive' : data.verdict;
    // The assistant does not hear of it, because it can do nothing about it any more.
    const gaps =
      data.verdict === 'pass' && this.#objected ? [...points, gap('verdict', 'objected_before')] : points;
    const asked = this.#heard.has('no_reason') ? { asked_back: true as const } : {};
    // These two belong to the question after the review.
    const { earlier: _, next_step: __, ...answer } = data;
    return { points, outcome: { state: 'review', answer: { ...answer, verdict }, gaps, ...asked } };
  }

  /** The answer to the question after a review. It can add something to that review, and take nothing away. */
  async #again(input: unknown, first: Reviewed): Promise<{ points: Point[]; outcome: Outcome | null }> {
    const { task } = this.#job;
    const look = this.#secondLook;
    if (task.kind !== 'review' || !look || !this.#after) throw new TypeError('nothing more was asked');
    if (this.#net.catches(textsIn(input))) throw new PrivateWord();
    const { data, error } = ReviewAnswerSchema.safeParse(input);
    // Nothing but these two and the findings counts here, and what stood in the review stays there.
    const added = data && { ...data, issue_reproduced: 'not_attempted' as const, checklist: [] };
    this.#objected ||= added ? objects(added, task.changeset) : seemsToObject(input);
    if (!added) return { points: formPoints(error!), outcome: null };
    const { earlier = [], next_step } = added;
    const against = namesReason(added, task.changeset);
    const points = [
      ...this.#leaks([
        ...earlier.map(({ note }, index): Outgoing => [`earlier ${index + 1}, note`, note, 'prose']),
        ['next_step, reason', next_step?.reason ?? '', 'prose'],
        ...findingTexts(added),
      ]),
      ...this.#unreadParts('earlier', this.#ofJob),
      ...(await checkSecondLook(added, {
        ...{ look, changeset: task.changeset, before: this.#before, after: this.#after },
        remarks_kept_apart: task.remarks_kept_apart,
        objected: against || objects(first.answer, task.changeset),
      })),
    ];
    const answer: ReviewAnswer = {
      ...first.answer,
      verdict: against ? 'fail' : first.answer.verdict,
      findings: together(first.answer.findings, added.findings),
      earlier,
      ...(next_step ? { next_step } : {}),
    };
    const objected = this.#objected && answer.verdict === 'pass' ? [gap('verdict', 'objected_before')] : [];
    return { points, outcome: withGaps({ ...first, answer }, [...points, ...objected]) };
  }

  async #change(input: unknown): Promise<{ points: Point[]; outcome: Outcome | null; edited: Edited }> {
    const { task, leftOut } = this.#job;
    const { data, error } = ChangeAnswerSchema.safeParse(input);
    if (error) return { points: formPoints(error), outcome: null, edited: this.#edited };
    if (task.kind !== 'change') throw new TypeError('this job is no change');
    const { summary, give_up_reason, finished } = data;
    const built = await buildChange(data, {
      ...task,
      before: this.#before,
      now: this.#after ?? this.#before,
      edited: this.#edited,
      shown: this.#shown,
      leftOut,
    });
    const added = new Map(
      built.changeset?.files.map(({ path, hunks }) => [path, hunks.flatMap(({ add }) => add).join('\n')]),
    );
    // The person should hear that a project tried it, also when an edit is refused for another reason.
    this.#catchHalves(built.changeset ? added : data.files.map((file) => [file.path, newLines(file)]));
    const points = [
      ...this.#leaks([
        ['summary', summary, 'prose'],
        ['give_up_reason', give_up_reason ?? '', 'prose'],
        ...data.files.flatMap(({ path }, index): Outgoing[] => [
          [`files ${index + 1}, path`, path, 'code'],
          [`files ${index + 1}, new lines`, added.get(path) ?? '', 'code'],
        ]),
      ]),
      ...(finished ? this.#wholeJob() : []),
      ...built.points,
    ];
    const { changeset } = built;
    return {
      points,
      outcome: { state: 'change', summary, give_up_reason, changeset },
      edited: built.edited,
    };
  }

  async #plan(input: unknown): Promise<{ points: Point[]; outcome: Outcome | null }> {
    const { task } = this.#job;
    const { data, error } = PlanAnswerSchema.safeParse(input);
    if (error) return { points: formPoints(error), outcome: null };
    if (task.kind !== 'plan') throw new TypeError('this job is no plan');
    const { give_up_reason } = data;
    const { plan, points } = checkPlan(data, task);
    return {
      points: [
        ...this.#leaks([['give_up_reason', give_up_reason ?? '', 'prose'], ...(plan ? textsOf(plan) : [])]),
        ...this.#wholeJob(),
        ...points,
      ],
      outcome: plan === null && give_up_reason === null ? null : { state: 'plan', plan, give_up_reason },
    };
  }

  /** Work on half a job is no work, so nothing that is missing there can stay open. */
  #wholeJob(): Point[] {
    return this.#unreadParts().map((point) => ({ ...point, gap: false }));
  }

  #unreadParts(what: 'job' | 'earlier' = 'job', before = 0): Point[] {
    return this.#parts
      .map((_, index) => index + 1)
      .filter((part) => part > before && !this.#partsGiven.has(part))
      .map((part) => gap(`${what}, part ${part}`, 'part_not_read'));
  }

  /**
   * Half of a private word can stand in each of two files, also when they were edited in different steps, or in the name
   * of a file and its first line. The second half can stand first.
   */
  #catchHalves(files: Iterable<readonly [name: string, lines: string]>): void {
    const forwards = [...files];
    for (const all of [forwards, forwards.toReversed()])
      for (const texts of [[...all.map(([name]) => name), ...all.map(([, lines]) => lines)], all.flat()])
        if (this.#net.catches(texts.join('\n'))) throw new PrivateWord();
    if (this.#net.catchesAcross(forwards.flat())) throw new PrivateWord();
  }

  #leaks(texts: readonly Outgoing[]): Point[] {
    // Half of it in one place and half in another one is as good as the whole, so all fields are also read together,
    // in both orders, and each with each other one.
    const fields = Map.groupBy(texts, ([place]) => place.split(', ').at(-1)!);
    const together = [...fields.values()].flat().map(([, text]) => text);
    const net = this.#net;
    for (const order of [together, together.toReversed()])
      if (net.catches(order.join('\n'))) throw new PrivateWord();
    if (net.catchesAcross(texts.map(([, text]) => text))) throw new PrivateWord();
    // Then it does not end the job, but a sentence still has no reason to say it, in whatever way it is written.
    const quoted = this.#emailIsPublic
      ? new PrivateNet({ email: this.#job.private_words.email, folders: [] })
      : null;
    return texts.flatMap(([place, text, kind]) => {
      const leaks = new Set(leaksIn(text, kind, net, this.#shown.had));
      if (leaks.has('private')) throw new PrivateWord();
      if (kind === 'prose' && quoted?.catches(text)) leaks.add('email');
      return [...leaks].flatMap((leak) => (leak === 'private' ? [] : wrong(place, leak)));
    });
  }
}

const findingTexts = ({ findings }: ReviewAnswer): Outgoing[] =>
  findings.flatMap(({ path, summary }, index): Outgoing[] => [
    [`findings ${index + 1}, path`, path ?? '', 'code'],
    [`findings ${index + 1}, summary`, summary, 'prose'],
  ]);

const isStep = (input: unknown): boolean =>
  typeof input === 'object' && input !== null && 'finished' in input && input.finished === false;

/** Where it stands in the answer, the text itself, and how it will be shown. */
type Outgoing = [place: string, text: string, kind: Kind];
