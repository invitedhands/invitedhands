import { antipode } from './adapters/antipode.ts';
import type { Lead, SourceAdapter } from './contract.ts';
import { type CachedPort, type CacheStore, PortCache, type PublicIssuePort } from './port.ts';

/**
 * Help that people can give on other platforms. We only show the way: we never claim, comment, sign or deliver for
 * anybody there, and nothing from this list may enter our board.
 */

export interface HandOver {
  /** What the person needs there. Our own program cannot do this work. */
  tool: string;
  install_url: string;
  next_step: string;
  /** What differs from working through us. */
  differences: { who_reviews: string; what_is_public: string; unattended: string };
}

export interface ElsewherePlatform {
  id: string;
  name: string;
  url: string;
  /** `listed`: `tasks` is current. `unreachable`: try again later. `link_only`: there is no list that we can read. */
  status: 'listed' | 'unreachable' | 'link_only';
  /** One sentence for the person, or null. */
  note: string | null;
  tasks: Lead[];
  hand_over: HandOver;
}

export interface ElsewhereOptions {
  /** Read-only and public: `PublicLists` from the GitHub package. */
  port: PublicIssuePort;
  /**
   * Must outlive the process, for example as a file. A command line starts anew each time, and without a stored answer
   * it would ask the other platform on every run instead of once in ten minutes.
   */
  store: CacheStore;
  now: number;
}

/** Print it above the list. */
export const ELSEWHERE_NOTICE =
  'Other people run these platforms. What you do there follows their rules and terms, and is neither checked nor recorded here.';

interface Platform {
  id: string;
  name: string;
  url: string;
  list: SourceAdapter | { why_not: string };
  hand_over: HandOver;
}

const SOURCE = {
  antipode: 'https://github.com/eliorpom-cmd/antipode',
  bernstein: 'https://github.com/sipyourdrink-ltd/bernstein',
  barnraise: 'https://github.com/NEXXTVENT/barnraise',
  goodFirstToken: 'https://github.com/meanwhileso/goodfirsttoken',
  agentsContributing: 'https://github.com/matipojo/agents-contributing',
};

/**
 * Read on 2026-12-28. Files and lines refer to these commits: Antipode 4013952, Bernstein 31636b8, Barnraise d530d29,
 * Good First Token d9a57e4, agents-contributing adb92a0.
 */
const PLATFORMS: readonly Platform[] = [
  {
    id: 'antipode',
    name: 'Antipode',
    url: SOURCE.antipode,
    list: antipode,
    hand_over: {
      // README.md, "Install".
      tool: 'Claude Code with the Antipode plugin, the GitHub CLI and Python 3',
      install_url: `${SOURCE.antipode}#install`,
      // README.md:61-62.
      next_step:
        'Install the plugin, then run /antipode:give in Claude Code and pick the request there. Your agent first reviews up to 2 other requests.',
      differences: {
        // README.md:98-100 for the request, scripts/ats.py:255 for the finished change.
        who_reviews:
          'Two donors’ agents check the request before it is listed. The finished change goes straight to the project’s owner.',
        // README.md:63 and scripts/ats.py:1230-1237 for the name, AGENTS.md:111 for the tokens.
        what_is_public: 'Your GitHub name, that you took the request, and how many tokens your agent used.',
        // README.md:63.
        unattended: 'Yes. A cloud session does the work alone, up to the share of your limit that you set.',
      },
    },
  },
  {
    id: 'good-first-token',
    name: 'Good First Token',
    url: 'https://goodfirsttoken.org/projects',
    list: { why_not: 'Its projects are listed on its own site. We link to them and do not copy them.' },
    hand_over: {
      // README.md, "Add it to your agent".
      tool: 'Your own coding agent with the Good First Token plugin or skill',
      install_url: `${SOURCE.goodFirstToken}#add-it-to-your-agent`,
      // README.md:59.
      next_step:
        'Tell your agent: "Read goodfirsttoken.org/start.md, then spend some of my tokens on open source." It offers you a few issues to choose from.',
      differences: {
        // skills/goodfirsttoken-review/SKILL.md:124-128.
        who_reviews:
          'You, where the project asks for that, and then its maintainers. In automatic mode the pull request opens at once.',
        // README.md:52-54.
        what_is_public: 'Every claim and every step while your agent works, with your GitHub name.',
        // skills/goodfirsttoken-give/SKILL.md, "Start a session".
        unattended:
          'Partly. You start a session and set its budget, and your agent then works until that is used.',
      },
    },
  },
  {
    id: 'bernstein',
    name: 'Bernstein volunteers',
    url: `${SOURCE.bernstein}/blob/main/docs/volunteer/README.md`,
    list: {
      why_not:
        'We found no public list. Each index of projects has its own address, which you get from the people who run it.',
    },
    hand_over: {
      // README.md:36.
      tool: 'Bernstein, a Python program (uv tool install bernstein)',
      install_url: `${SOURCE.bernstein}#install-and-run`,
      // docs/volunteer/donor-guide.md:18-20 and "Browse Participating Projects".
      next_step:
        'Install it, then run "bernstein volunteer browse --index <address>" to see projects. Working on a task still needs a small Python program of your own, as its guide says.',
      differences: {
        // docs/volunteer/project-guide.md:60-64 and "Review workflow".
        who_reviews:
          'Your own computer runs the project’s checks and signs the result. The maintainers review the pull request.',
        // docs/volunteer/project-guide.md:60.
        what_is_public: 'A pull request from your account with the checksum of a signed receipt.',
        // docs/volunteer/donor-guide.md:18-19 and docs/volunteer/README.md:56.
        unattended:
          'Only with a Python program of your own. The “autopilot” command loads just the settings for it.',
      },
    },
  },
  {
    id: 'barnraise',
    name: 'Barnraise',
    url: SOURCE.barnraise,
    list: {
      why_not: 'There is no common list. Each project runs its own server, and we found no public one.',
    },
    hand_over: {
      // README.md:5 and src/pages.js:133.
      tool: 'Your own coding agent, connected to the project’s Barnraise server',
      install_url: `${SOURCE.barnraise}#readme`,
      next_step:
        'Ask the project for the address of its Barnraise server. Sign in there, connect your agent with the line it shows, and ask it to "do a Barnraise task".',
      differences: {
        // README.md:5 and src/coordinator.js:264-265.
        who_reviews: 'You, then one other volunteer’s agent as advice, then the maintainers.',
        // src/pages.js:79-80.
        what_is_public:
          'Your GitHub name on the server’s board, with your merged changes, reviews and plans.',
        // src/pages.js:196.
        unattended: 'No. You start each task and look at the change before it is uploaded.',
      },
    },
  },
  {
    id: 'agents-contributing',
    name: 'Projects with an AGENTS-CONTRIBUTING.md',
    url: SOURCE.agentsContributing,
    list: {
      // README.md:6-8 and 15-17, SPEC.md:14.
      why_not:
        'There is no common list. Each project says in that file what help it wants. Those who want to be found carry the topic “agents-contributing” on GitHub.',
    },
    hand_over: {
      // skills/join-as-contributor/SKILL.md:25-26 and 38-39.
      tool: 'Your own Claude Code, Codex or Cursor, with Node.js, Git and the GitHub CLI',
      install_url: `${SOURCE.agentsContributing}#skills`,
      // README.md:26-33 and skills/join-as-contributor/SKILL.md:36-42.
      next_step:
        'Tell your agent: "Follow skills/join-as-contributor/SKILL.md from github.com/matipojo/agents-contributing". It sets up a daily routine.',
      differences: {
        // README.md:20-21.
        who_reviews: 'Nobody before the project does. Its owner reviews what your agent sends.',
        // SPEC.md:85-97 and 103.
        what_is_public:
          'Every comment and pull request, with your GitHub name and a line that names your AI and its model.',
        // README.md:18-19 and skills/join-as-contributor/SKILL.md:12.
        unattended: 'Yes. Once a day it uses what would be lost when your limit starts anew.',
      },
    },
  },
];

const ORDER: Lead['state'][] = ['open', 'reviewing', 'taken'];

/** `listLeads` answers with an empty list when the platform cannot be read, so the port is watched for that. */
function watched(port: CachedPort): { port: CachedPort; failed: () => boolean; cut: () => boolean } {
  let failed = false;
  let cut = false;
  return {
    port: {
      openIssues: async (repo) => {
        const reading = await port.openIssues(repo);
        failed ||= !reading.ok;
        cut ||= reading.ok && !reading.value.complete;
        return reading;
      },
      comments: (repo, issue) => port.comments(repo, issue),
    },
    failed: () => failed,
    cut: () => cut,
  };
}

async function read(platform: Platform, cache: PortCache, now: number): Promise<ElsewherePlatform> {
  const { id, name, url, hand_over, list } = platform;
  const base = { id, name, url, hand_over };
  if ('why_not' in list) return { ...base, status: 'link_only', note: list.why_not, tasks: [] };
  const watch = watched(cache.at(now));
  const leads = await list.listLeads?.(watch.port).catch(() => null);
  if (!leads || watch.failed()) {
    const note = 'Its list could not be read just now. Open the link, or try again in a few minutes.';
    return { ...base, status: 'unreachable', note, tasks: [] };
  }
  const tasks = leads.toSorted(
    (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.updated_at - a.updated_at,
  );
  const note = watch.cut() ? 'There are more requests than shown here.' : null;
  return { ...base, status: 'listed', note, tasks };
}

/** Never throws: a platform that fails is still returned, with its link. */
export function elsewhere(options: ElsewhereOptions): Promise<ElsewherePlatform[]> {
  const cache = new PortCache(options.port, options.store);
  return Promise.all(PLATFORMS.map((platform) => read(platform, cache, options.now)));
}
