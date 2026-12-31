import { answerIn, type Gh } from '../github-login.ts';

/**
 * Asks GitHub with the login that the program `gh` holds, so that it answers more than 60 questions an hour and says
 * what this account may do. It can only read, and only at GitHub. Nobody sees the login, this program included.
 */
export const readWithLogin =
  (gh: Gh): typeof fetch =>
  async (address, init) => {
    const { origin, pathname, search } = new URL(String(address));
    const accept = new Headers(init?.headers).get('accept') ?? 'application/vnd.github+json';
    if (origin !== 'https://api.github.com' || init?.method !== 'GET')
      throw new TypeError('this login only reads at GitHub');
    init.signal?.throwIfAborted();
    const about = ['api', '--hostname', 'github.com', '--include', '--method', 'GET'];
    const { out } = await gh([...about, '--header', `Accept: ${accept}`, `${pathname}${search}`], '');
    const answer = answerIn(out);
    if (!answer) throw new TypeError('the program "gh" gave no answer from GitHub');
    const more = /^link:\s*([^\r\n]+)/im.exec(answer.head)?.[1];
    return new Response(answer.text, { status: answer.status, ...(more ? { headers: { link: more } } : {}) });
  };
