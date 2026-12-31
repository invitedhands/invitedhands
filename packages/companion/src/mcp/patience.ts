import { PRODUCT } from '@invitedhands/protocol';
import type { Outcome } from './tool.ts';

/** What a model reads after a no. A tool that ends its `next` with this counts as closed by the person. */
export const NOT_AGAIN = 'The person said no or closed it. Do not ask again and do not persuade.';

/**
 * Twice, and not once: somebody who pressed the wrong key can say so in the chat and see the question again. A model that
 * was fooled cannot ask until somebody presses the wrong key.
 */
const MOST = 2;

/** The fixed commands that bring a question back, because a person picks them and no model. */
const BROUGHT_BACK_BY: Readonly<Record<string, readonly string[]>> = {
  start: ['next_session', 'go_on', 'set_up_helping'],
  setup: ['set_up_helping', 'change_settings'],
  remove: ['remove_everything'],
};

/** How often the person closed the question of each tool in this conversation. */
export class Patience {
  readonly #closed = new Map<string, number>();

  note(tool: string, { next }: Outcome): void {
    if (typeof next === 'string' && next.endsWith(NOT_AGAIN))
      this.#closed.set(tool, (this.#closed.get(tool) ?? 0) + 1);
  }

  picked(command: string): void {
    for (const tool of BROUGHT_BACK_BY[command] ?? []) this.#closed.delete(tool);
  }

  /** Why the question of this tool is not shown any more, or null. */
  whyNot(tool: string): string | null {
    if ((this.#closed.get(tool) ?? 0) < MOST) return null;
    const command = Object.keys(BROUGHT_BACK_BY).find((name) => BROUGHT_BACK_BY[name]!.includes(tool));
    const way = command
      ? `they type "/${command}" and pick the entry of ${PRODUCT.name} that ends with (MCP), or start a new conversation`
      : 'they start a new conversation';
    return `The person closed this question ${MOST} times, so it is not shown again in this conversation. Do not persuade. If they want it after all, ${way}.`;
  }
}
