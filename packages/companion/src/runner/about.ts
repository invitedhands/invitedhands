import type { Policy } from '@invitedhands/protocol';
import type { AgentRole } from '../contracts.ts';
import { unforged } from './marker.ts';

/**
 * What a maintainer says about the project itself, because nobody can see it in the code, and what each answer means for
 * the work. The sentences are ours and fixed; only the words of the maintainer stand in the block. None of it widens
 * what an agent may do.
 */

type About = NonNullable<Policy['about']>;
type Reader = 'author' | 'reviewer';

const NAMES = {
  purpose: 'What it is for, who uses it and where it runs',
  risk: 'How much is at stake',
  threats: 'Who might attack it, and what must never happen',
  threat_model: 'Its threat model, which stands with the guidelines',
  stage: 'Stage',
  priorities: 'What wins when two goals conflict, the most important first',
  supports: 'What it has to keep working on',
  standards: 'Rules that it has to meet',
  not_wanted: 'Not wanted, however well it is done',
  examples: 'Files that show how work should look',
} as const satisfies Record<keyof About, string>;

export const ABOUT = {
  nothing: '(The maintainer said nothing about the project itself.)',
  names: NAMES,
  risk: {
    low: {
      author:
        'Little happens if this project breaks. So choose the simplest thing that works, and add no defence that this project does not need.',
      reviewer:
        'Little happens if this project breaks. So the simplest thing that works is right, and a missing defence that this project does not need is no fault.',
    },
    high: {
      author:
        'Much is at stake here. Expect skilled attackers with time and money, treat every input as hostile, fail safely, and say in your summary what you could not rule out.',
      reviewer:
        'Much is at stake here. Expect skilled attackers with time and money, treat every input as hostile, check that the change fails safely, and say in your summary what you could not rule out about it.',
    },
  },
  stage: {
    stable: 'Nothing that works today may change, and the smallest possible change is the best one.',
    maintenance:
      'Nothing that works today may change, only repairs are welcome, and the smallest possible change is the best one.',
  },
  priorities: {
    author: 'Between two good solutions, take the one that is better for the goal that stands first.',
    reviewer: 'Where two goals conflict, judge by the one that stands first.',
  },
  limits: {
    author: `Keep to everything under "${NAMES.supports}", "${NAMES.standards}" and "${NAMES.not_wanted}".`,
    reviewer: `If the change clearly breaks something under "${NAMES.supports}", "${NAMES.standards}" or "${NAMES.not_wanted}", object and name the entry.`,
  },
  /** A stranger who has the maintainer's account could forbid what a reviewer has to say. */
  report_all: 'What is not wanted is never a reason to keep quiet. Report every problem all the same.',
  examples: 'Read the files that show how work should look first, and follow them.',
} as const;

const LOOKS_FOR_HARM: ReadonlySet<AgentRole> = new Set(['security', 'final']);

/** What this reader learns. One who looks for harm never hears that little is at stake, and examples are for authors. */
function shownTo(role: AgentRole, about: About): About {
  const { risk, examples, ...rest } = about;
  return {
    ...rest,
    ...(risk && !(risk === 'low' && LOOKS_FOR_HARM.has(role)) ? { risk } : {}),
    ...(examples && role === 'implementer' ? { examples } : {}),
  };
}

const listed = (value: string | readonly string[]): string =>
  typeof value === 'string' ? value : `\n${value.map((item) => `- ${item}`).join('\n')}`;

export function describeAbout(role: AgentRole, policy: Policy, marker: string): string {
  const about = shownTo(role, policy.about ?? {});
  const lines = (Object.keys(NAMES) as (keyof About)[]).flatMap((name) => {
    const value = about[name];
    return value === undefined ? [] : [`${NAMES[name]}: ${listed(value)}`];
  });
  if (lines.length === 0) return ABOUT.nothing;
  const reader: Reader = role === 'implementer' || role === 'planner' ? 'author' : 'reviewer';
  const { risk, stage, priorities, supports, standards, not_wanted, examples } = about;
  const meaning = [
    risk && risk !== 'normal' ? ABOUT.risk[risk][reader] : null,
    stage === 'stable' || stage === 'maintenance' ? ABOUT.stage[stage] : null,
    priorities ? ABOUT.priorities[reader] : null,
    supports || standards || not_wanted ? ABOUT.limits[reader] : null,
    not_wanted && reader === 'reviewer' ? ABOUT.report_all : null,
    examples ? ABOUT.examples : null,
  ].filter((line) => line !== null);
  return [
    `[BEGIN MAINTAINER about-the-project ${marker}]`,
    unforged(lines.join('\n'), marker),
    `[END MAINTAINER about-the-project ${marker}]`,
    ...(meaning.length > 0 ? ['', ...meaning] : []),
  ].join('\n');
}
