/** Names that hold a secret, both as an object key and as an environment variable. */
const SECRET_NAME =
  /token(?:_|$)|api_?key|access_?key|private_?key|secret(?!ar)|passw|passphrase|credential|(?:^|_)auth(?:orization)?$|cookie$/i;

/** Names that are too common to hide as an object key, such as `issue_key`. */
const SECRET_ENV_NAME = /_key$|_pat$|_license$|_auth_config$|webhook/i;

/** Git reads its settings in numbered sets, so dropping one breaks it. Proxies and package indexes carry a login. */
const KEPT_ENV_NAME = /^git_|proxy$|index_url$/i;

/** Text that is a secret whatever it is called. */
const SECRET_VALUE = new RegExp(
  [
    '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)',
    '\\bsk-[\\w-]{16,}',
    '\\bgh[pousr]_\\w{20,}',
    '\\bgithub_pat_\\w{20,}',
    '\\bglpat-[\\w-]{16,}',
    '\\bnpm_\\w{30,}',
    '\\bxox[a-z]-[\\w-]{10,}',
    '\\bA[KS]IA[0-9A-Z]{16}\\b',
    '\\bAIza[\\w-]{30,}',
    '\\beyJ[\\w-]{10,2000}\\.[\\w-]{10,4000}\\.[\\w-]{10,1000}',
    // The password in a URL.
    '(?<=://[^\\s/:@]{0,200}:)[^\\s/@]{1,500}(?=@)',
  ].join('|'),
  'g',
);

/** `NAME=value`, `name: value` and `--name value`. The name and the sign stay readable. */
const NAMED_SECRET =
  /((?<![\w-])(?:[\w-]{0,60}(?:token|api[_-]?key|access[_-]?key|private[_-]?key|secret|passw(?:or)?d|passphrase)["']?\s{0,5}[=:]\s{0,5}|authorization["']?\s{0,5}[=:]\s{0,5}(?:\w{1,20}\s+)?|--[\w-]{0,40}(?:token|key|secret|password)\s+))("[^"]*"|'[^']*'|[^\s"',;&]+)/gi;

const HIDDEN = '***';

/**
 * The environment for a program that an agent or a connector starts. Leaves out this
 * process's own secrets, such as provider keys and the daemon token.
 */
export function childProcessEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        (KEPT_ENV_NAME.test(entry[0]) ||
          !(
            SECRET_NAME.test(entry[0]) ||
            SECRET_ENV_NAME.test(entry[0]) ||
            entry[1].search(SECRET_VALUE) !== -1
          )),
    ),
  );
}

function redactText(text: string): string {
  return text.replace(SECRET_VALUE, HIDDEN).replace(NAMED_SECRET, `$1${HIDDEN}`);
}

/** Copies a value and hides the fields with a secret name. Also hides secrets inside text, unless `onText` differs. */
export function redactSecrets(value: unknown, onText: (text: string) => string = redactText): unknown {
  if (typeof value === 'string') return onText(value);
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, onText));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        SECRET_NAME.test(key.replaceAll('-', '_')) ? HIDDEN : redactSecrets(child, onText),
      ]),
    );
  }
  return value;
}

const AUDIT_TEXT_CHARS = 2_000;
const AUDIT_TOTAL_CHARS = 10_000;

/** Tool input for the audit log: secrets hidden, and long text and lists cut. */
export function toAuditValue(value: unknown): unknown {
  let left = AUDIT_TOTAL_CHARS;
  const cut = (node: unknown): unknown => {
    left -= 1;
    if (typeof node === 'string') {
      const kept = Math.max(0, Math.min(node.length, AUDIT_TEXT_CHARS, left));
      left -= kept;
      return kept === node.length ? node : `${node.slice(0, kept)}… [${node.length - kept} more characters]`;
    }
    if (Array.isArray(node)) {
      const items: unknown[] = [];
      for (const item of node) {
        if (left <= 0) return [...items, `[${node.length - items.length} more items]`];
        items.push(cut(item));
      }
      return items;
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node)) {
        if (left <= 0) break;
        left -= key.length;
        out[key] = cut(child);
      }
      return out;
    }
    return node;
  };
  return cut(redactSecrets(value));
}
