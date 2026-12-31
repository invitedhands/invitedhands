import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as moment } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { NOW, ROOT } from './helpers.ts';

/** `packages/web/list.html` with its real scripts, and just enough of a browser to run them. */

const file = (name: string): string => readFileSync(`${ROOT}packages/web/${name}`, 'utf8');
export const LIST = file('list.html');

export class Element {
  readonly tag: string;
  readonly id: string;
  children: Element[] = [];
  className = '';
  value = '';
  href = '';
  target = '';
  rel = '';
  type = '';
  hidden = false;
  disabled = false;
  focused = 0;
  #text = '';
  readonly #listeners = new Map<string, (event: object) => unknown>();

  constructor(tag: string, id = '') {
    this.tag = tag;
    this.id = id;
  }
  get textContent(): string {
    return this.#text + this.children.map(({ textContent }) => textContent).join('');
  }
  set textContent(text: unknown) {
    this.children = [];
    this.#text = String(text);
  }
  /** Text becomes markup in no way here, so a script that tries fails its test. */
  set innerHTML(_: string) {
    assert.fail('the page wrote markup');
  }
  append(...parts: Element[]): void {
    for (const part of parts) assert.ok(part instanceof Element, 'only elements of its own');
    this.children.push(...parts);
  }
  replaceChildren(...parts: Element[]): void {
    this.textContent = '';
    this.append(...parts);
  }
  addEventListener(name: string, listener: (event: object) => unknown): void {
    this.#listeners.set(name, listener);
  }
  focus(): void {
    this.focused++;
  }
  async does(name: string): Promise<void> {
    await this.#listeners.get(name)!({ preventDefault: () => {} });
  }
  /** Every element below this one, in the order of the page. */
  all(tag?: string): Element[] {
    const below = this.children.flatMap((child) => [child, ...child.all()]);
    return tag === undefined ? below : below.filter((one) => one.tag === tag);
  }
  /** What a person reads, piece by piece. */
  get pieces(): string[] {
    return this.all()
      .filter(({ children }) => children.length === 0)
      .map(({ textContent }) => textContent)
      .filter(Boolean);
  }
}

/** `answer`: the board. It gets the path that the page asked for. */
export async function openList(
  answer: (path: string, init: RequestInit) => Response | Promise<Response>,
  hash = '',
) {
  const elements = [...LIST.matchAll(/<([a-z0-9]+)[^>]*\sid="([^"]+)"/g)].map(
    ([, tag, id]) => new Element(tag!, id),
  );
  const byId = (id: string): Element => {
    const found = elements.find((element) => element.id === id);
    assert.ok(found, `the script looks for #${id}`);
    return found;
  };
  const asked: string[] = [];
  const window = new Element('window');
  let address = hash;
  let changed = Promise.resolve();
  const document = {
    title: '',
    getElementById: byId,
    createElement: (tag: string) => new Element(tag),
  };
  const context = createContext({
    document,
    location: {
      get hash() {
        return address;
      },
      set hash(next: string) {
        address = next;
        changed = window.does('hashchange');
      },
    },
    addEventListener: window.addEventListener.bind(window),
    fetch: async (path: string, init: RequestInit) => {
      assert.equal(typeof path, 'string');
      asked.push(path);
      return answer(path, init);
    },
    Date: class extends Date {
      static override now = () => NOW;
    },
    ...{ URL, URLSearchParams, AbortSignal },
  });
  for (const [, name] of LIST.matchAll(/<script src="([^"]+)" defer>/g))
    runInContext(file(name!), context, { filename: name! });
  const list = byId('list');
  const reads = (): boolean =>
    byId('state').textContent.startsWith('Reading') || list.all('button').some(({ disabled }) => disabled);
  /** Until the page is done. An answer that never comes does not hold the test up. */
  const settled = async (): Promise<void> => {
    for (let round = 0; round < 50 && reads(); round++) await moment();
  };
  await settled();
  return {
    ...{ asked, byId, document, list },
    address: () => address,
    state: () => byId('state').textContent,
    /** Everything that came from the board. */
    links: () => list.all('a'),
    press: async (text: string, which = 0): Promise<void> => {
      const button = list.all('button').filter(({ textContent }) => textContent === text)[which];
      assert.ok(button, `no button "${text}"`);
      await button.does('click');
      await settled();
    },
    type: async (text: string): Promise<void> => {
      byId('repository').value = text;
      await byId('ask').does('submit');
      await changed;
      await settled();
    },
    follow: async (next: string): Promise<void> => {
      address = next;
      await window.does('hashchange');
      await settled();
    },
  };
}
