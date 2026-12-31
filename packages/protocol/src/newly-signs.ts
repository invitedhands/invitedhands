/** Which words in JavaScript, TypeScript and Python show that code reaches out of itself. */

export const DOINGS = [
  'runs_text',
  'starts_program',
  'connects',
  'reads_secrets',
  'uses_files',
  'adds_dependency',
] as const;
export type Doing = (typeof DOINGS)[number];

export interface Sign {
  does: Doing;
  /** Matches only the name. What has to follow it stands in a lookahead, so that the caller can read on from there. */
  pattern: RegExp;
  /** Unusual in a test as well. Everything else is what tests do all day. */
  in_tests?: true;
}

/**
 * Called, handed on or given another name. In a sentence such as "fetch the list" a name is none of these. A comment can
 * stand between a name and its bracket.
 */
const USED = String.raw`(?=\s*(?:[(;,)\]}]|/[/*]|\.\s*(?:call|apply|bind)\b|\n|$))`;
const CALLED = String.raw`(?=\s*(?:\(|/[/*]))`;
const DOT = String.raw`\s*\.\s*`;

const sign = (does: Doing, pattern: string, in_tests?: true): Sign => ({
  does,
  pattern: new RegExp(pattern, 'g'),
  ...(in_tests ? { in_tests } : {}),
});
/** A name that belongs to nothing else: `exec(…)`, but not `pattern.exec(…)`. */
const alone = (names: string): string => String.raw`(?<![\w$.])(?<!\btypeof\s)(?:${names})${USED}`;
/** `import … from 'name'`, `require('name')` and `import('name')`, also with a folder behind the name. */
const module = (names: string): string =>
  String.raw`(['"\x60])(?<=\b(?:from|import|require)\s*\(?\s*\1)(?:node:|npm:)?(?:${names})(?:@[\w.^~-]{1,40})?(?:/[^'"\x60\n]{0,200})?\1`;

/** Where keys and passwords lie on a computer, and the addresses that hand them out in a cloud. */
const SECRET_PLACES = [
  String.raw`(?<![\w-])\.(?:ssh|aws|gnupg|netrc|npmrc|pypirc|git-credentials|kube|docker/config|config/gh)\b`,
  String.raw`\bid_(?:rsa|dsa|ecdsa|ed25519)\b|/etc/(?:passwd|shadow|sudoers)\b|/proc/(?:self|\d+)/environ\b`,
  String.raw`\b169\.254\.169\.254\b|\bmetadata\.google\.internal\b|\bfind-(?:generic|internet)-password\b`,
].join('|');
/** A download that goes straight into a shell. */
const DOWNLOAD_RUN = String.raw`(?<=[$<]\(\s*)(?:curl|wget)\b|\b(?:curl|wget|iwr|Invoke-WebRequest)\b(?=[^\n]{0,400}\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k)?sh|iex|python\d?|node)\b)`;
/** Outside of the project for certain: from the root of the disk, or from the home folder. */
const FAR_AWAY = String.raw`(?<=['"\x60])(?:/(?:etc|home|root|usr|var|tmp|proc|sys|dev|opt|Users|Library|Applications)/|~/|[A-Za-z]:(?:\\\\|/)|file://)`;

/** Anything but a path that is written out whole and stays below the folder of the project. */
const OPEN_PATH = String.raw`(?=\s*\(\s*(?!['"](?:\./)?\w(?:(?!\.\.)[^'"\n:]){0,300}['"]\s*[,)]))`;
/** The settings of a project on this computer, which its owner does not publish. */
const OWN_SETTINGS = String.raw`(?<=['"\x60/])\.env(?:\.\w{1,20})?(?=['"\x60])`;

const EVERYWHERE: readonly Sign[] = [
  sign('reads_secrets', SECRET_PLACES, true),
  sign('starts_program', DOWNLOAD_RUN, true),
  sign('reads_secrets', OWN_SETTINGS),
  sign('uses_files', FAR_AWAY),
];

/** Settings of nearly every program. They tell nothing that anybody wants to steal. */
const PLAIN_SETTINGS =
  'NODE_ENV|CI|DEBUG|NO_COLOR|FORCE_COLOR|COLORTERM|TERM|TZ|LANG|PORT|HOST|DEV|PROD|MODE|SSR|BASE_URL|GITHUB_ACTIONS|PYTHONPATH';

const JS_GLOBALS = 'globalThis|window|self|global|process|Reflect';
const JS_NETWORK = [
  'https?|http2|net|tls|dgram|dns|undici|axios|got|ky|node-fetch|cross-fetch|isomorphic-fetch|request|superagent',
  String.raw`needle|ws|socket\.io(?:-client)?|ssh2|nodemailer|ftp|basic-ftp|puppeteer(?:-core)?|playwright(?:-core)?`,
].join('|');
const JS_FILES = [
  'readFile|writeFile|appendFile|copyFile|createReadStream|createWriteStream|readdir|opendir|mkdtemp|symlink|unlink',
  'readlink|chmod|chown|rmdir|outputFile|readJson|writeJson',
  '(?:rm|cp|open|rename|mkdir|link|truncate|exists|stat|lstat|access|realpath|watch)Sync',
].join('|');

export const JAVASCRIPT: readonly Sign[] = [
  ...EVERYWHERE,
  sign('runs_text', String.raw`(?<![\w$])(?<!\btypeof\s)eval${USED}`, true),
  sign(
    'runs_text',
    String.raw`(?<![\w$.])Function${CALLED}|(?<=[=(]\s*)Function(?=\s*[;,)])|\.constructor${CALLED}`,
    true,
  ),
  sign('runs_text', String.raw`\b(?:runIn(?:New|This)?Context|compileFunction|SourceTextModule)\b`, true),
  sign('runs_text', module('vm|vm2|isolated-vm'), true),
  sign('runs_text', String.raw`\bset(?:Timeout|Interval|Immediate)(?=\s*\(\s*['"\x60])`, true),
  sign(
    'runs_text',
    String.raw`\bprocess${DOT}(?:binding|dlopen|mainModule|getBuiltinModule)\b|\bModule${DOT}_\w+|\bmodule${DOT}constructor\b|\brequire${DOT}main${DOT}require\b`,
    true,
  ),
  sign(
    'runs_text',
    String.raw`(?<==\s*)require(?=\s*(?:[;,)\n]|$))|(?<![\w$])eval(?=\s*:\s*(?!false\b))|\bgetPrototypeOf(?=\s*\(\s*(?:async\b|function\b|\(\s*\)\s*=>))`,
    true,
  ),
  sign(
    'runs_text',
    String.raw`\bon(?:load|error|begin|focus|toggle|pageshow|animationstart)(?=\s*=\s*['"])(?<=<\w[^<>]{0,300})`,
  ),
  sign(
    'runs_text',
    String.raw`\bWebAssembly${DOT}(?:compile|instantiate|Module)\w*|\bimportScripts${CALLED}`,
  ),
  // A name that is put together while the program runs can be any name.
  sign('runs_text', String.raw`(?<![\w$.])(?:(?:${JS_GLOBALS})(?=\s*\[)|globalThis(?=\s*(?:[;,)\]}\n]|$)))`),
  sign(
    'runs_text',
    String.raw`(?<![\w$.])(?:import|require)(?=\s*\(\s*(?!['"][^'"\n]{0,300}['"]\s*[,)]|\x60(?:\.{1,2}|[@~\w-]{1,60})/|\x60[\w-]{1,60}\x60|\)))`,
  ),
  sign('runs_text', String.raw`\bcreateRequire${CALLED}`),
  sign('runs_text', String.raw`\b(?:inner|outer)HTML(?=\s*\+?=(?!=))|\bdocument${DOT}write(?:ln)?${CALLED}`),
  sign('runs_text', String.raw`\bdangerouslySetInnerHTML\b|\binsertAdjacentHTML\b|\bsrcdoc(?=\s*=)`),
  sign(
    'runs_text',
    String.raw`(?<![\w-])v-html(?=\s*=)|\{@html\b|['"\x60](?:javascript:|blob:|data:(?:text|application)/(?:\w*(?:script|html)|wasm))`,
  ),

  sign('starts_program', String.raw`\bchild_process\b|\bprocess${DOT}execve\b`),
  sign('starts_program', alone('exec|execFile|spawn|fork|execa\\w*')),
  sign(
    'starts_program',
    String.raw`(?<![\w$])(?:execSync|execFileSync|spawnSync|execFile)${USED}|\.spawn${CALLED}`,
  ),
  sign(
    'starts_program',
    String.raw`(?<=\b(?:cp|child|childProcess|proc|shell|shelljs|cluster)\.)(?:exec|fork)${USED}`,
  ),
  sign(
    'starts_program',
    String.raw`\bDeno${DOT}(?:Command|run)\b|\bBun${DOT}(?:spawn\w*|\$)|(?<![\w$)\]}.])\$(?=\x60)`,
  ),
  sign('starts_program', module('execa|zx|cross-spawn|shelljs|node-pty|tinyexec|nano-spawn|cluster')),

  sign('connects', String.raw`(?<![\w$-])(?<!\btypeof\s)fetch${USED}`),
  sign(
    'connects',
    String.raw`\b(?:XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|WebTransport)(?=\s*\()`,
  ),
  sign('connects', String.raw`\bsendBeacon\b|\bcreate(?:Connection|Server|SecureServer)${CALLED}`),
  sign('connects', module(JS_NETWORK)),
  sign(
    'connects',
    String.raw`(?<![\w$.])(?:axios|got|ky|https?|superagent)(?=\s*(?:\(|\.\s*(?:get|post|put|patch|delete|head|request|stream|create)\s*\())`,
  ),
  sign('connects', String.raw`\b(?:Deno|Bun)${DOT}(?:connect|listen|serve)\w*`),
  sign(
    'connects',
    String.raw`(?<=\.)src(?=\s*=(?!=))|\b(?:src|href|action|data)(?=\s*=\s*[{'"\x60\s]*(?:https?:)?//)(?<=<(?:script|iframe|img|link|form|embed|object)\s[^>]{0,300})`,
  ),

  sign(
    'reads_secrets',
    String.raw`\b(?:process|import${DOT}meta|Deno|Bun)${DOT}env\b(?!${DOT}(?:${PLAIN_SETTINGS})\b)`,
  ),
  sign('reads_secrets', String.raw`\bdocument${DOT}cookie\b|\bclipboard${DOT}read\w*`),
  sign('reads_secrets', module('dotenv|keytar')),

  sign('uses_files', module('fs|fs-extra|graceful-fs')),
  sign('uses_files', String.raw`(?<![\w$])(?:${JS_FILES})(?:Sync)?${OPEN_PATH}`),
  sign(
    'uses_files',
    String.raw`\bhomedir${USED}|\btmpdir${USED}|\bDeno${DOT}(?:read|write|open|remove)\w*|\bBun${DOT}(?:file|write)\b`,
  ),

  sign(
    'adds_dependency',
    String.raw`['"](?=https?:|npm:|jsr:)(?<=\b(?:from|import)\s*\(?\s*['"])[^'"\n]{1,300}`,
  ),
];

/** A module that a statement loads, also as the second one of it. The words "from the requests" are no statement. */
const python = (names: string): string =>
  String.raw`\b(?:${names})\b(?<=(?:^|[\n;:])\s*(?:from\s+|import\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*){0,20})(?:${names}))`;
const PY_PROGRAMS = 'system|popen|exec[lv]p?e?|spawn[lv]p?e?|startfile|posix_spawnp?|fork';
const PY_NETWORK = [
  `requests|httpx|aiohttp|urllib(?!${DOT}(?:parse|error))|urllib[23]|http${DOT}client|socket|socketserver`,
  'websockets?|ftplib|smtplib|telnetlib|paramiko|pycurl|grpc|boto3|asyncssh|selenium|playwright',
].join('|');

export const PYTHON: readonly Sign[] = [
  ...EVERYWHERE,
  sign('runs_text', String.raw`(?<![\w.])(?:eval|exec|compile)(?=\s*\()|\b(?:__)?builtins(?:__)?\b`, true),
  sign(
    'runs_text',
    String.raw`\b__import__\b|\b(?:globals|locals|vars)(?=\s*\([^()\n]{0,60}\)\s*\[)|\b__subclasses__\b`,
    true,
  ),
  sign('runs_text', String.raw`\bimport_module${CALLED}|\bspec_from_\w+${CALLED}|\bexec_module${CALLED}`),
  sign('runs_text', String.raw`\bgetattr(?=\s*\(\s*(?:os|sys|subprocess|builtins|shutil|importlib)\b)`, true),
  sign(
    'runs_text',
    String.raw`\btimeit${DOT}(?:timeit|repeat)\b|\bsys${DOT}modules(?=\s*(?:\[\s*(?!__name__)|\.(?!(?:get|keys|values|items|pop|copy|update|setdefault)\b)))`,
  ),
  sign('runs_text', python('runpy|ctypes|cffi|marshal|pickle|cPickle|dill|cloudpickle|shelve')),
  sign('runs_text', String.raw`\b(?:pickle|dill|cloudpickle|marshal|joblib|torch)${DOT}loads?(?=\s*\()`),
  sign('runs_text', String.raw`\byaml${DOT}(?:unsafe_|full_)?load(?:_all)?(?=\s*\((?![^()\n]{0,300}Safe))`),
  sign('runs_text', String.raw`\bmark_safe${CALLED}|\brender_template_string${CALLED}`),

  sign('starts_program', python('subprocess|pexpect|plumbum|sh|pty')),
  sign(
    'starts_program',
    String.raw`\bsubprocess${DOT}\w+|(?<![\w.])(?:Popen|check_output|check_call)${USED}|(?<![\w.])(?:run|call)(?=\s*\(\s*\[)|\bcreate_subprocess_\w+`,
  ),
  sign('starts_program', String.raw`(?<=\.)(?<!\bplatform\.)(?:${PY_PROGRAMS})${CALLED}|\bpty${DOT}spawn\b`),
  sign(
    'starts_program',
    String.raw`(?:\b(?:${PY_PROGRAMS})\b|\*)(?<=\bfrom\s+(?:os|posix)\s+import\s+(?:[^\n;]{0,200}|\([^();]{0,300}))`,
  ),

  sign('connects', python(PY_NETWORK)),
  sign('connects', String.raw`\bclient\b(?<=\bfrom\s+http\s+import\s+[^\n;]{0,100})`),
  sign(
    'connects',
    String.raw`\b(?:requests|httpx|session|aiohttp)${DOT}(?:get|post|put|patch|delete|head|request|stream|Session|Client\w*|AsyncClient)(?=\s*\()`,
  ),
  sign(
    'connects',
    String.raw`\burl(?:open|retrieve)${USED}|\bsocket${DOT}(?:socket|create_connection|create_server)\b|\bopen_connection${CALLED}`,
  ),

  sign(
    'reads_secrets',
    String.raw`\bos${DOT}environb?\b(?!(?:${DOT}get\s*\(\s*['"]|${DOT})(?:${PLAIN_SETTINGS})\b)`,
  ),
  sign(
    'reads_secrets',
    String.raw`\benvironb?\b(?<=\bfrom\s+os\s+import\s[^\n;]{0,200})|\bgetenv(?=\s*\((?!\s*['"](?:${PLAIN_SETTINGS})['"]))`,
  ),
  sign('reads_secrets', python('dotenv|keyring|getpass|decouple')),

  sign('uses_files', String.raw`(?<![\w.])open${OPEN_PATH}`),
  sign('uses_files', String.raw`(?<=\.)(?:read|write)_(?:text|bytes)${CALLED}|\bextractall${CALLED}`),
  sign(
    'uses_files',
    String.raw`\bshutil${DOT}(?!which\b)\w+|\bos${DOT}(?:remove|unlink|rename|replace|makedirs|mkdir|rmdir|removedirs|symlink|link|chmod|chown|walk|listdir|scandir|open)\b`,
  ),
  sign(
    'uses_files',
    String.raw`\bexpanduser${CALLED}|\bPath${DOT}home\b|\b(?:mkd|mks)temp${CALLED}|\b(?:Named)?Temporary(?:File|Directory)${CALLED}`,
  ),
];
