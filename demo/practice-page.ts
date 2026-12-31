import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { renderDiff } from '@invitedhands/protocol';
import { WANTS } from '../packages/companion/src/maintainer/basics.ts';
import { namedCheck } from '../packages/companion/src/maintainer/inbox.ts';
import { CONTENT_POLICY, document, type Html, html } from '../packages/companion/src/page/html.ts';
import type { Page } from '../packages/companion/src/page/server.ts';
import type { Person } from './person.ts';
import type { Offer, Village } from './village.ts';
import type { WaitingPull } from './waiting-pull.ts';
import { openWebsite, type Website } from './website.ts';

/** The start page of the practice world. It leads to the real pages of a maintainer, and plays the parts of the others and of GitHub. */

const ADDRESS = '127.0.0.1';
const DAY_MS = 24 * 60 * 60 * 1000;
/** As the page of the maintainer calls it. */
const CHECKS = WANTS.find(({ value }) => value === 'checks')!.label;

interface Seat {
  person: Person;
  /** Where the program was started. */
  folder?: string;
  page: Page | null;
}

export class PracticePage {
  /** Resolves when the person ended the practice, or after a day without a click. */
  readonly ended: Promise<void>;
  readonly #village: Village;
  readonly #website: Website;
  readonly #secret = randomBytes(16).toString('hex');
  readonly #server: Server;
  readonly #maintainer: Seat;
  #origin = '';
  #end: () => void = () => undefined;
  #idle: NodeJS.Timeout | null = null;
  /** What goes on right now. The page looks again by itself until it is over. */
  #busy: string | null = null;

  static async open(village: Village): Promise<PracticePage> {
    const page = new PracticePage(village, await openWebsite(village.world));
    await new Promise<void>((resolve, reject) => {
      page.#server.once('error', reject);
      page.#server.listen(0, ADDRESS, resolve);
    });
    page.#origin = `http://${ADDRESS}:${(page.#server.address() as AddressInfo).port}`;
    page.#touch();
    return page;
  }

  private constructor(village: Village, website: Website) {
    this.#village = village;
    this.#website = website;
    this.#maintainer = { person: village.maintainer, folder: village.diary, page: null };
    this.ended = new Promise((resolve) => {
      this.#end = resolve;
    });
    this.#server = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        console.error('The practice world had a problem:', error);
        response.writeHead(500).end();
      });
    });
  }

  get link(): string {
    return `${this.#origin}/${this.#secret}`;
  }

  async close(): Promise<void> {
    if (this.#idle) clearTimeout(this.#idle);
    await this.#maintainer.page?.close();
    this.#website.close();
    this.#server.close();
    this.#server.closeAllConnections();
  }

  #touch(): void {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = setTimeout(this.#end, DAY_MS);
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const base = `/${this.#secret}/`;
    const path = request.url === `/${this.#secret}` ? base : (request.url ?? '');
    response.setHeader('Content-Security-Policy', CONTENT_POLICY);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Connection', 'close');
    if (`http://${request.headers.host}` !== this.#origin || !path.startsWith(base)) {
      response.writeHead(404).end();
      return;
    }
    this.#touch();
    const what = path.slice(base.length);
    if (request.method === 'POST') {
      request.resume();
      if (request.headers.origin !== this.#origin) {
        response.writeHead(403).end();
        return;
      }
      if (what === 'end') {
        // Not before the browser has it, because the end closes every connection.
        response.on('close', this.#end);
        this.#answer(
          response,
          'Practice is over',
          html`<p>Everything was deleted. You can close this window.</p>`,
        );
        return;
      }
      this.#press(what);
      response.writeHead(303, { Location: base }).end();
      return;
    }
    if (what === 'maintainer') {
      // Not with a button: a browser does not let a form lead to another address.
      response.writeHead(303, { Location: await this.#link(this.#maintainer) }).end();
      return;
    }
    if (what === 'list') {
      const { world, diaryName } = this.#village;
      const Location = this.#website.list(`${world.maintainer}/${diaryName}`);
      response.writeHead(303, { Location }).end();
      return;
    }
    const { waiting } = this.#village;
    if (what === 'waiting') {
      this.#answer(response, waiting.pull.title, this.#waitingView(waiting));
      return;
    }
    const offer = this.#village.offers.find(({ number }) => what === `change-${number}`);
    if (offer?.link) {
      this.#answer(response, offer.title, this.#offerView(offer, offer.link));
      return;
    }
    if (what !== '') {
      response.writeHead(404).end();
      return;
    }
    if (this.#busy === null) this.#answer(response, 'Practice world', this.#start());
    else
      this.#answer(response, 'One moment', html`<p><strong>${this.#busy}</strong></p>${this.#story()}`, {
        seconds: 1,
        to: base,
      });
  }

  #answer(
    response: ServerResponse,
    title: string,
    body: Html,
    refresh?: { seconds: number; to: string },
  ): void {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(document({ title, body, base: null, stays: 'a day', ...(refresh ? { refresh } : {}) }));
  }

  async #link(seat: Seat): Promise<string> {
    if (!seat.page || seat.page.over) seat.page = await seat.person.page(seat.folder, DAY_MS);
    return seat.page.freshLink();
  }

  #press(what: string): void {
    const village = this.#village;
    const all: Record<string, [text: string, act: () => Promise<void>]> = {
      others: ['The others are working. This takes a few seconds.', () => village.othersWork()],
      day: ['A day passes.', async () => village.pass(1)],
      week: ['A week passes.', async () => village.pass(7)],
      steal: ['Somebody publishes a version.', async () => village.steal()],
      publish: ['The file goes to GitHub.', () => village.publish()],
      approve: ['The label goes on the issue.', () => village.approve()],
      ask: ['The label goes on the pull request.', () => village.askForCheck()],
      final: ['Your AI makes the check.', () => village.finalCheck()],
    };
    const tampered = /^tamper-(\d+)$/.exec(what);
    if (tampered) all[what] = ['A line is added.', () => village.tamper(Number(tampered[1]))];
    const chosen = Object.hasOwn(all, what) ? all[what] : undefined;
    if (!chosen || this.#busy !== null) return;
    this.#busy = chosen[0];
    void chosen[1]()
      .catch((error: unknown) => console.error('The practice world had a problem:', error))
      .finally(() => {
        this.#busy = null;
      });
  }

  // ---------------------------------------------------------------- what the page says

  #button(to: string, text: string): Html {
    return html`<form class="inline" method="post" action="/${this.#secret}/${to}"><button>${text}</button></form>`;
  }

  #open(to: string, text: string): Html {
    return html`<p><a href="/${this.#secret}/${to}" target="_blank" rel="noopener"><strong>${text}</strong></a> (opens in a new tab)</p>`;
  }

  #story(): Html {
    const { story } = this.#village;
    return html`<ul>${story
      .slice(-12)
      .reverse()
      .map((line) => html`<li>${line}</li>`)}</ul>`;
  }

  #offers(): Html {
    const { offers } = this.#village;
    if (offers.length === 0)
      return html`<p>None yet. A change gets here when others have checked it and agree.</p>`;
    return html`<ul>${offers.map(({ link, number, title, project, pull, altered }) =>
      link
        ? html`<li><a href="/${this.#secret}/change-${number}">${title}</a><br><span class="hint">Pull request #${number} of ${project}, by ${pull.author}${altered ? '. Somebody changed it afterwards' : ''}</span></li>`
        : html`<li>${title}<br><span class="hint">Only a preview, as the policy of ${project} says. So nothing was offered to the maintainer, who finds it in the list of the noticeboard.</span>${this.#open('list', 'Open that list')}</li>`,
    )}</ul>`;
  }

  /** What GitHub would show. */
  #offerView({ number, pull, evidence, altered }: Offer, link: string): Html {
    return html`<p><a href="/${this.#secret}/">Back</a></p>
<section class="notice"><p><strong>Is it what the others checked?</strong> Copy this address:</p><pre>${link}</pre><p>Go to “Check a pull request” on the page of the maintainer, and paste it there.</p>${
      altered
        ? html`<p>Somebody added a line after the check. The page has to find that.</p>`
        : html`<div>${this.#button(`tamper-${number}`, 'Let somebody add a line afterwards')} Then check it once more.</div>`
    }</section>
<section><h2>The text, as ${pull.author} would send it</h2><pre>${pull.body}</pre></section>
<section><h2>The change</h2><pre>${renderDiff(evidence.changeset)}</pre></section>`;
  }

  #waitingView({ number, weeks, pull, changeset }: WaitingPull): Html {
    return html`<p><a href="/${this.#secret}/">Back</a></p>
<p>Pull request #${number} of ${pull.project}, opened by ${pull.author} ${weeks} weeks ago. Nobody has read it, and all tests of the project pass.</p>
<section><h2>What ${pull.author} wrote</h2><pre>${pull.body}</pre></section>
<section><h2>The change</h2><pre>${renderDiff(changeset)}</pre></section>`;
  }

  #start(): Html {
    const { world, diaryName, waiting } = this.#village;
    return html`
<section class="notice"><p>Here you can try everything without breaking anything. The page that you open below is the real one, and so are the rules and signatures behind it. <strong>The people, their AI and GitHub are made up.</strong> No AI is asked, nothing costs anything, and nothing leaves this computer.</p>
<p>Links to github.com lead nowhere here, because these projects do not exist there.</p>
<p>Volunteers have no page. They talk to their own assistant or type commands, and both can be tried as well.</p></section>

<section><h2>1. Get help, as a maintainer</h2>
${this.#open('maintainer', 'Open the page of a maintainer')}
<p>You are <code>${world.maintainer}</code> now, with two projects: <code>${world.repository}</code> takes part already, and <code>${world.maintainer}/${diaryName}</code> does not yet.</p>
<ol><li>Go to “My policy” there, and answer the questions. That is all the setup there is. Save the file at the end.</li>
<li>${this.#button('publish', 'Put the file on GitHub')}</li>
<li>${this.#button('approve', 'Put the label on an issue')} That is how a maintainer says yes to one piece of work, and how volunteers find the project.</li>
<li>${this.#button('others', 'Let the others work')} What they finish stands below, under “Finished changes”.</li>
<li>${this.#button('final', 'Let my own AI make the final check')} Only when you kept that check for yourself. For real you type <code>${namedCheck('final_check', `${world.maintainer}/${diaryName}`)}</code>, and the change waits until then.</li></ol>
<p class="hint">Steps 2 and 3 are what you would do on GitHub yourself. A real pull request would also stand under “What waits for me”. Made-up work never gets that far, on purpose.</p></section>

<section><h2>2. Finished changes</h2><p>Open one to see what a maintainer gets. There you can also let somebody tamper with it, and see whether the check finds that.</p>${this.#offers()}</section>

<section><h2>3. A pull request that waits for weeks</h2>
<p>${waiting.pull.author} opened <a href="/${this.#secret}/waiting">a pull request</a> in <code>${world.maintainer}/${diaryName}</code> ${waiting.weeks} weeks ago, and nobody has had the time to read it. Let volunteers read it first.</p>
<ol><li>Go to “My policy” on the page of the maintainer, tick “${CHECKS}”, and save. You can tick only that.</li>
<li>${this.#button('publish', 'Put the file on GitHub')}</li>
<li>${this.#button('ask', 'Put the label on the pull request')}</li>
<li>${this.#button('others', 'Let the others work')} Then look at “What waits for me”.</li></ol></section>

<section><h2>4. When somebody steals your account</h2>
<p>Thieves take over the account of a maintainer at npm and publish a poisoned version, and everybody who uses the project gets it. <code>${world.repository}</code> has asked for the warning, with one line in its file.</p>
<ol><li>${this.#button('steal', 'Let somebody steal the npm account')}</li>
<li>Go to “What waits for me” on the page of the maintainer. The warning stands above the list, and leads to the question “Was this you?”</li>
<li>Say no, and read what to do now.</li></ol></section>

<section><h2>5. The others, and time</h2>
<div>${this.#button('others', 'Let the others work')}${this.#button('day', 'Let a day pass')}${this.#button('week', 'Let a week pass')}</div>
<p><strong>What happened so far,</strong> the newest first:</p>${this.#story()}</section>

<section><h2>When you have seen enough</h2><div>${this.#button('end', 'End the practice and delete everything')}</div>
<p class="hint">Or press Ctrl+C in the window where you started it. The practice world lives in one temporary folder, and that is deleted.</p></section>`;
  }
}
