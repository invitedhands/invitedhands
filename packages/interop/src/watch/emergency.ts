import type { RepoRef } from '@invitedhands/protocol';

/**
 * What to do when an account was taken over. Written beforehand, so that it needs no AI and no internet. The order
 * matters: as long as a thief has the email account, everything that is taken back can be lost again.
 */
export interface EmergencyStep {
  title: string;
  /** Short lines, in the order in which they are done. */
  lines: string[];
  /** What is typed in a terminal. `BAD` and `GOOD` stand for versions that only the person knows. */
  commands: string[];
  /** Short enough to be typed from paper on another device. */
  links: { label: string; address: string }[];
}

/** When nobody named a project, these stand where the real names belong. */
const ANY = { owner: 'OWNER', name: 'PROJECT' };
const ANY_PACKAGE = 'PACKAGE';

export function emergency(
  { owner, name }: RepoRef = ANY,
  packages: readonly string[] = [ANY_PACKAGE],
): EmergencyStep[] {
  const project = `https://github.com/${owner}/${name}`;
  const [first = ANY_PACKAGE, ...others] = packages;
  const link = (label: string, address: string): { label: string; address: string } => ({ label, address });
  return [
    {
      title: 'Use another device',
      lines: [
        'Take the computer that you work on off the network. Do not wipe it and do not switch it off, because it shows what happened.',
        'Do everything below on another device. Write down the time now.',
      ],
      commands: [],
      links: [],
    },
    {
      title: 'Your email account',
      lines: [
        'Whoever has it gets everything else back. Change its password first, and sign out everywhere else.',
        'Look for rules there that send your mail to somebody else, and delete them.',
      ],
      commands: [],
      links: [],
    },
    {
      title: 'Stop the bad version',
      lines: [
        'Point `latest` to the last good version, and put a warning on the bad one. This always works, also when npm does not let you remove a version.',
        'Then press "Report malware" on the page of the package. The people at npm can remove it.',
        ...(others.length > 0 ? [`Do the same for your other packages: ${others.join(', ')}.`] : []),
        'If you cannot sign in, ask another maintainer of the package to do this now.',
      ],
      commands: [
        `npm dist-tag add ${first}@GOOD latest`,
        `npm deprecate ${first}@BAD "Do not use this version. It is not from us."`,
      ],
      links: [
        link('The package', `https://www.npmjs.com/package/${first}`),
        link('If you cannot sign in at npm', 'https://www.npmjs.com/support'),
      ],
    },
    {
      title: 'Tell people now, in one sentence',
      lines: [
        `For example: "Do not install ${first} BAD. My account was taken over, and I am working on it."`,
        'Write it where the attacker cannot delete it: on your own website, in a social network, or from the account of another maintainer. An issue in the project is not enough.',
      ],
      commands: [],
      links: [],
    },
    {
      title: 'Lock them out',
      lines: [
        'New passwords at GitHub and npm. Then sign out all other devices, and remove keys, tokens and apps that you do not know. When in doubt, remove all of them.',
        'Look for what they may have added in the project: people with rights, keys, webhooks, runners and workflows.',
        'Look at the settings of each package at npm for people and trusted publishers that you do not know.',
      ],
      commands: [`npm owner ls ${first}`, 'npm token list'],
      links: [
        link('New password at GitHub', 'https://github.com/password_reset'),
        link('Two-step login', 'https://github.com/settings/security'),
        link('Signed-in devices', 'https://github.com/settings/sessions'),
        link('Keys', 'https://github.com/settings/keys'),
        link('Tokens', 'https://github.com/settings/tokens'),
        link('Apps', 'https://github.com/settings/applications'),
        link('People with rights in the project', `${project}/settings/access`),
        link('Keys of the project', `${project}/settings/keys`),
        link('Webhooks', `${project}/settings/hooks`),
        link('Runners', `${project}/settings/actions/runners`),
        link('Settings of the package', `https://www.npmjs.com/package/${first}/access`),
      ],
    },
    {
      title: 'Change the secrets',
      lines: [
        'Every key that a workflow of the project can use may be known now. Make a new one at each service, and delete the old one there.',
      ],
      commands: [],
      links: [link('Secrets of the project', `${project}/settings/secrets/actions`)],
    },
    {
      title: 'Look at what changed',
      lines: [
        'Go through all pushes since the last version that you are sure about, and through what happened in your account.',
        'Publish a new version only after that, and from a clean device. Then publish a security advisory, so that programs warn everybody who has the bad version.',
      ],
      commands: [],
      links: [
        link('All pushes', `${project}/activity`),
        link('What happened in your account', 'https://github.com/settings/security-log'),
        link('Security advisory', `${project}/security/advisories/new`),
      ],
    },
    {
      title: 'If somebody pays for the software',
      lines: [
        'In the EU, a company that sells it may have to report this within 24 hours. The time counts from when you knew, which is the time that you wrote down. Call a lawyer today.',
      ],
      commands: [],
      links: [],
    },
  ];
}
