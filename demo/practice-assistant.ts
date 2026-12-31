import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { PRODUCT, renderDiff } from '@invitedhands/protocol';
import { z } from 'zod';
import { serve } from '../packages/companion/src/mcp/server.ts';
import type { Village } from './village.ts';

/**
 * The practice world inside somebody's own assistant. The assistant and the person are real, and so is our program that
 * the assistant talks to. The projects, the other people and GitHub are made up. A few tools are added to the real ones,
 * for what the made-up people do and for the time that passes.
 */

/** What the assistant knows from the start. */
const ABOUT = [
  `This is the practice world of ${PRODUCT.name}. The person tries out how it is to help open-source projects.`,
  'The projects, the other volunteers and GitHub are made up, nothing leaves this computer, and jobs cost nothing because no AI does them.',
  'Links to github.com lead nowhere here. Behave as you would with the real program, but say that it is practice when it matters.',
  'The tools that start with "practice_" exist only here. Offer practice_others_work after the person sent a result, so that they see how it goes on.',
  'When a form asks for the GitHub name, any name works here, also a made-up one.',
].join(' ');

type Result = Record<string, unknown>;
interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  run(village: Village, input: Record<string, unknown>): Promise<Result> | Result;
}

/** What happened since `before` lines of the story. */
const since = ({ story }: Village, before: number): Result => ({ what_happened: story.slice(before) });
const number = z.int().describe('The number of a finished change.');

const TOOLS: Tool[] = [
  {
    name: 'practice_others_work',
    title: 'Practice: let the others work',
    description:
      'The made-up volunteers do what there is for them: they write, review and test. Tell the person in a few sentences what happened.',
    input: z.strictObject({}),
    async run(village) {
      const before = village.story.length;
      await village.othersWork();
      return since(village, before);
    },
  },
  {
    name: 'practice_let_time_pass',
    title: 'Practice: let time pass',
    description: 'Moves the clock of the practice world on, for example when the limit of a week is reached.',
    input: z.strictObject({ days: z.int().min(1).max(60) }),
    run(village, { days }) {
      const before = village.story.length;
      village.pass(days as number);
      return since(village, before);
    },
  },
  {
    name: 'practice_finished_changes',
    title: 'Practice: show what the maintainers got',
    description:
      'Lists the finished changes. With a number, shows the text and the change as the maintainer would see them.',
    input: z.strictObject({ number: number.optional() }),
    run({ offers }, { number: wanted }) {
      if (wanted === undefined)
        return {
          finished: offers.map((offer) => ({
            number: offer.number,
            title: offer.title,
            project: offer.project,
            by: offer.pull.author,
            only_a_preview: offer.link === null,
            changed_afterwards: offer.altered,
          })),
        };
      const offer = offers.find((item) => item.number === wanted);
      if (!offer) return { problem: 'There is no finished change with this number.' };
      return { text: offer.pull.body, change: renderDiff(offer.evidence.changeset) };
    },
  },
  {
    name: 'practice_cheat',
    title: 'Practice: somebody cheats',
    description:
      'A made-up attacker adds a line to a finished change, after everybody agreed to it. Then the check runs, before and after.',
    input: z.strictObject({ number }),
    async run(village, { number: wanted }) {
      const offer = village.offers.find((item) => item.number === wanted);
      if (!offer?.link)
        return { problem: 'Only a change that was offered as a pull request can be changed.' };
      const check = async (): Promise<string> =>
        (await village.maintainer.run('check', offer.link!)).text.trim();
      const before = await check();
      await village.tamper(offer.number);
      return { check_before: before, check_after: await check() };
    },
  },
  {
    name: 'practice_stolen_account',
    title: 'Practice: somebody steals an account',
    description:
      'A made-up thief takes over the npm account of a maintainer and publishes a version. Afterwards the person can ask you whether anything looked unusual, and show_warnings has the answer.',
    input: z.strictObject({}),
    run(village) {
      const before = village.story.length;
      village.steal();
      return since(village, before);
    },
  },
];

const listed = TOOLS.map(({ name, title, description, input }) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(input, { io: 'input' });
  return { name, title, description, inputSchema };
});

interface Message {
  id?: string | number;
  method?: string;
  params?: { name?: string; arguments?: unknown };
  result?: Record<string, unknown>;
}

/** Empty for whatever is no message. The real server says what is wrong with it. */
function messageIn(line: string): Message {
  try {
    return (JSON.parse(line) as Message | null) ?? {};
  } catch {
    return {};
  }
}

/** Sits between the assistant and the real server, and adds to it. Everything it does not know goes through unchanged. */
export async function practiceServer(
  village: Village,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  const [toServer, fromServer] = [new PassThrough(), new PassThrough()];
  const asked = new Map<string | number, string>();
  const send = (message: unknown): unknown => output.write(`${JSON.stringify(message)}\n`);

  async function own(tool: Tool, { id, params }: Message): Promise<void> {
    const given = tool.input.safeParse(params?.arguments ?? {});
    const value = given.success ? await tool.run(village, given.data) : { problem: given.error.message };
    const content = [{ type: 'text', text: JSON.stringify(value) }];
    send({
      jsonrpc: '2.0',
      id,
      result: { resultType: 'complete', content, structuredContent: value, isError: 'problem' in value },
    });
  }

  createInterface({ input: fromServer }).on('line', (line) => {
    const message = messageIn(line);
    const method = message.id === undefined ? undefined : asked.get(message.id);
    if (method && message.result) {
      asked.delete(message.id!);
      const { result } = message;
      if (method === 'tools/list') result.tools = [...(result.tools as unknown[]), ...listed];
      else result.instructions = `${ABOUT} ${result.instructions}`;
    }
    send(message);
  });
  const real = serve(village.assistant(), toServer, fromServer);
  for await (const line of createInterface({ input })) {
    const message = messageIn(line);
    const tool = message.method === 'tools/call' && TOOLS.find(({ name }) => name === message.params?.name);
    if (tool) {
      void own(tool, message).catch(() =>
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error' } }),
      );
      continue;
    }
    if (message.id !== undefined && ['tools/list', 'initialize', 'server/discover'].includes(message.method!))
      asked.set(message.id, message.method!);
    toServer.write(`${line}\n`);
  }
  toServer.end();
  await real;
}
