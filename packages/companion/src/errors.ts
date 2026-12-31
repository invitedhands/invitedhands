/** Exit codes are part of the interface: scripts and tests rely on them. */
export const EXIT = {
  ok: 0,
  /** The command ran and found a problem, or something unexpected went wrong. */
  problem: 1,
  usage: 2,
  /** Onboarding or enrolment is not finished. */
  setup: 3,
  /** Your own settings (stop, budget, consent) do not allow it. */
  blocked: 4,
  /** You said no, or closed the prompt. */
  declined: 5,
  /** The board or another service could not be reached, or refused. */
  network: 6,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/**
 * An expected failure: what happened, and what to do next. Printed without a stack trace. `words` are what somebody else
 * said about it, already marked as theirs. They never stand in `message`, which may go to a model.
 */
export class CliError extends Error {
  readonly exit: ExitCode;
  readonly next: string | null;
  readonly words: string[];
  constructor(exit: ExitCode, message: string, next: string | null = null, words: string[] = []) {
    super(message);
    this.exit = exit;
    this.next = next;
    this.words = words;
  }

  /** All of it, for a person. */
  get lines(): string[] {
    return [this.message, ...this.words, ...(this.next === null ? [] : [this.next])];
  }
}

export class Cancelled extends CliError {
  constructor(message = 'Cancelled.') {
    super(EXIT.declined, message);
  }
}

/** How a program ended, from `execFile`. Null when it never ran or was stopped. */
export const exitCodeOf = (error: { code?: unknown } | null): number | null =>
  error === null ? 0 : typeof error.code === 'number' ? error.code : null;

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
