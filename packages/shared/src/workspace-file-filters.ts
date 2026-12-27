// File / directory / suffix patterns that gate read access behind
// an approval. Read-only filesystem is now default-on for every role
// (`ALWAYS_AVAILABLE_AGENT_TOOLS` includes `view`/`ls`/`glob`/`grep`),
// so this filter is the only protection against agents inadvertently
// reading credentials, deploy tokens, or cloud-provider secrets out
// of the workspace.
//
// Maintenance note: when adding a new entry, also add a test case in
// `packages/shared/src/index.test.ts` so the matching logic doesn't
// silently regress.
const SENSITIVE_NAMES = new Set([
  '.git-credentials',
  '.netrc',
  '.npmrc',
  // Common credential-file names that don't have a sensitive suffix
  // and so wouldn't be caught by the suffix list. The QA review
  // specifically flagged that the previous list was too narrow.
  'credentials.json',
  'service-account.json',
  'service-account-key.json',
  'secrets.yaml',
  'secrets.yml',
  'firebase-adminsdk.json',
  'gha-creds.json',
  'token.json',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'authorized_keys',
  'known_hosts',
]);

const SENSITIVE_DIRS = new Set([
  '.aws',
  '.git',
  '.ssh',
  '.gcloud',
  '.azure',
  '.docker',
  '.kube',
  '.codex',
  'secrets',
]);

export const WORKSPACE_TREE_SKIP_DIRECTORY_NAMES = new Set([
  '.git',
  '.next',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'node_modules',
]);

export function shouldSkipWorkspaceTreeDirectory(name: string): boolean {
  return WORKSPACE_TREE_SKIP_DIRECTORY_NAMES.has(name);
}

const SENSITIVE_SUFFIXES = [
  '.cer',
  '.crt',
  '.der',
  '.env',
  '.key',
  '.p12',
  '.pem',
  '.pfx',
  // Provisioning / deploy / cloud secrets that travel as plain files.
  '.tfvars',
  '.tfvars.json',
  '.kubeconfig',
  '.pgpass',
  '.htpasswd',
  '.keystore',
  '.jks',
  '.gpg',
  '.asc',
];

// Pattern matching for filenames that don't fit clean
// suffix/dir/name buckets — e.g. `id_rsa.bak`, `id_rsa.old`,
// `*.private.pem`, `.npmrc.local`, dotfile variants of the
// credential-name set.
const SENSITIVE_PATTERNS: RegExp[] = [
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:[._-]|$)/i,
  /^\.?npmrc(?:[._-]|$)/i,
  /^\.?netrc(?:[._-]|$)/i,
  /(^|[._-])private[._-]key(\.|$)/i,
];

/**
 * One spelling for all names that macOS or Windows treat as the same file: `.ENV` opens `.env`, and `.ſsh`
 * (with a long s) opens `.ssh`. Upper case turns such letters into plain ones, which lower case alone does not.
 */
export function foldFileName(name: string): string {
  return name.toLowerCase().toUpperCase().toLowerCase();
}

export function isSensitiveWorkspacePath(filePath: string): boolean {
  const parts = foldFileName(filePath).split(/[\\/]+/).filter(Boolean);
  const name = parts[parts.length - 1] ?? '';
  if (!name) return false;

  if (name.startsWith('.env')) return true;
  if (SENSITIVE_NAMES.has(name)) return true;
  if (SENSITIVE_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  if (parts.some((part) => SENSITIVE_DIRS.has(part))) return true;
  if (SENSITIVE_PATTERNS.some((pattern) => pattern.test(name))) return true;
  return false;
}
