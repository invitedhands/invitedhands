import { PRODUCT } from '@invitedhands/protocol';
import type { Person } from '../flow/person.ts';
import type { FileAnswers, OwnResult } from '../own/index.ts';
import { safe } from '../terminal.ts';
import { mayStart } from './own-begin.ts';
import { atATerminal, OwnDesk } from './own-desk.ts';
import { runWaiting } from './own-run.ts';
import { sendUp, uploadByHand, type Written, whatGoesUp } from './own-send.ts';
import type { OwnEntry } from './own-store.ts';
import {
  changeBriefly,
  changeLines,
  checkedLines,
  fileBriefly,
  fileLines,
  nameOf,
  stateLine,
  uploadLines,
} from './own-words.ts';

/**
 * A maintainer lets their own AI work on their own project. The terminal, the page and an assistant use the same steps,
 * and a person answers each question. No job starts without a yes to it, and nothing goes up without a yes to exactly the
 * change that was shown. Our board is never asked.
 */

type Asks = Extract<OwnResult, { outcome: 'asks' }>;

export class OwnWork extends OwnDesk {
  /** From the start to the last question about each of them. */
  async work(person: Person, entries: readonly OwnEntry[], at_most: number | null = null): Promise<void> {
    await runWaiting(this, person, entries, at_most);
    // Until nobody answers. Whoever is away finds the rest later.
    for (const { id } of entries) if (!(await this.look(person, id))) return;
  }

  /** Asks whatever this job needs from the person, or shows its result. False when nobody answered. */
  async look(person: Person, id: string): Promise<boolean> {
    for (;;) {
      const entry = this.store.job(id);
      if (entry) this.requireMine([entry]);
      const result = entry?.result;
      if (!entry || !result) return true;
      if (result.outcome === 'written') return this.#decide(person, entry, result);
      if (result.outcome === 'checked') {
        const says = result.accepted ? 'has no objection' : 'does not agree with it';
        const brief = `Your AI has read ${nameOf(entry.job)} of ${this.name}, and ${says}.`;
        return this.tell(person, brief, checkedLines(entry, result));
      }
      if (result.outcome === 'changed') {
        const why = `The text of ${nameOf(entry.job)} in ${this.name} was changed after your yes, so nothing was started.`;
        if (!(await this.tell(person, why))) return false;
        if (!(await mayStart(this, person, [result.now]))) return true;
        const again = { ...entry, job: result.now, result: null, progress: null };
        await runWaiting(this, person, [this.store.save(again)]);
      } else if (result.outcome === 'asks') {
        const files = await this.#askFiles(person, entry, result);
        if (files === null || files === 'later') return files !== null;
        const next = { ...entry, files, progress: result.progress, result: null };
        await runWaiting(this, person, [this.store.save(next)]);
      }
      // At a terminal it stands above already.
      else return atATerminal(person) || this.tell(person, stateLine(entry));
    }
  }

  /** One question for each file, and never one for all of them. */
  async #askFiles(
    person: Person,
    { job, files: before }: OwnEntry,
    asks: Asks,
  ): Promise<FileAnswers | 'later' | null> {
    const files: FileAnswers = { yes: [...(before?.yes ?? [])], no: [...(before?.no ?? [])] };
    for (const file of asks.files) {
      const answer = await this.afterReading(person, {
        ...{ text: fileLines(job, file, asks), brief: fileBriefly(job, file) },
        ask: `May it change this file in ${this.name}, exactly like this?`,
        choices: [
          { value: 'yes', label: 'Yes, for this job' },
          { value: 'no', label: 'No. It writes the change without this file' },
          { value: 'later', label: 'I decide later' },
        ],
      });
      if (answer === 'yes') files.yes.push({ path: file.path, after: file.after });
      else if (answer === 'no') files.no.push(file.path);
      else return answer && 'later';
    }
    return files;
  }

  /** The change in full, then what would go up, then one question for exactly that. */
  async #decide(person: Person, entry: OwnEntry, result: Written): Promise<boolean> {
    const change = changeLines(entry, result);
    if (result.simulated && !this.ctx.deps.rehearsal)
      return this.tell(person, 'This was only a rehearsal, so there is nothing to upload.', change);
    const prepared = await whatGoesUp(this, person, result);
    const upload = prepared?.ok ? prepared.upload : null;
    const answer = await this.afterReading(person, {
      text: [
        ...change,
        ...(upload ? uploadLines(upload) : []),
        ...(prepared?.ok === false
          ? ['', `It cannot be uploaded right now. ${safe(prepared.why, 500)}`]
          : []),
      ],
      brief: changeBriefly(entry, result),
      about: nameOf(entry.job),
      ask: upload
        ? `Should exactly this go up to ${this.name}?`
        : `What should happen with this change for ${this.name}?`,
      choices: [
        ...(upload ? ([{ value: 'upload', label: 'I have read it. Upload it' }] as const) : []),
        ...(prepared ? [] : ([{ value: 'by_hand', label: 'I have read it. Go on to the upload' }] as const)),
        { value: 'later', label: 'Not now. It stays here' },
        { value: 'away', label: 'Throw it away' },
      ],
    });
    // Nothing is decided yet. The person reads it in the chat and is asked the next time.
    if (answer === 'chat') return true;
    if (answer === 'upload' && upload) return sendUp(this, person, entry, upload, this.ctx.deps.now());
    if (answer === 'by_hand') return uploadByHand(this, person, entry, result);
    if (answer === 'away') this.store.drop(entry);
    person.tell(
      `${answer === 'away' ? 'It was thrown away' : `It stays here. To see it again: ${PRODUCT.bin} do`}. Nothing was uploaded.`,
    );
    return answer !== null;
  }
}
