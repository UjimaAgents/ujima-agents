import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

/** Parsed `ujima init` flags. Every field may be missing until prompts fill it in. */
export interface InitArgs {
  organizationName?: string;
  ownerName?: string;
  ownerEmail?: string;
  ownerPassword?: string;
  workspaceRoot?: string;
  configPath?: string;
  providerKeys: Record<string, string>;
  /** `-p -` or `--prompt-password`: read password from stdin (piped) or a hidden prompt. */
  promptPassword: boolean;
}

export interface CompleteInitArgs extends InitArgs {
  organizationName: string;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
  workspaceRoot: string;
}

export const MIN_PASSWORD_LENGTH = 8;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

export function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2));
  return path;
}

/** Returns an error message when `path` is not an existing directory, otherwise null. */
export function projectFolderError(path: string): string | null {
  let isDirectory: boolean;
  try {
    isDirectory = statSync(path).isDirectory();
  } catch {
    return `project folder does not exist: ${path}`;
  }
  return isDirectory ? null : `project folder is not a directory: ${path}`;
}

export function parseInitArgs(argv: string[]): InitArgs {
  const result: InitArgs = { providerKeys: {}, promptPassword: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`ujima init: missing value for ${arg}`);
      return value;
    };
    switch (arg) {
      case '--name':
      case '-n':
        result.organizationName = next();
        break;
      case '--owner':
      case '-o':
        result.ownerName = next();
        break;
      case '--owner-email':
      case '-e':
        result.ownerEmail = next();
        break;
      case '--owner-password':
      case '-p': {
        const value = next();
        if (value === '-') {
          result.promptPassword = true;
        } else {
          result.ownerPassword = value;
        }
        break;
      }
      case '--prompt-password':
        result.promptPassword = true;
        break;
      case '--workspace':
      case '-w': {
        const workspaceRoot = resolve(expandHome(next()));
        const error = projectFolderError(workspaceRoot);
        if (error) throw new Error(`ujima init: ${error}`);
        result.workspaceRoot = workspaceRoot;
        break;
      }
      case '--config':
      case '-c':
        result.configPath = resolve(next());
        break;
      case '--provider': {
        const spec = next();
        const eq = spec.indexOf('=');
        if (eq <= 0) {
          throw new Error(`ujima init: --provider expects name=key, got "${spec}"`);
        }
        result.providerKeys[spec.slice(0, eq)] = spec.slice(eq + 1);
        break;
      }
      default:
        throw new Error(`ujima init: unknown argument "${arg}"`);
    }
  }
  return result;
}

/** Non-interactive mode: every field must come from flags (or piped stdin for the password). */
export function assertRequiredInitFlags(args: InitArgs): void {
  if (!args.organizationName) throw new Error('ujima init: --name is required');
  if (!args.ownerName) throw new Error('ujima init: --owner is required');
  if (!args.ownerEmail) throw new Error('ujima init: --owner-email is required');
  if (!args.promptPassword && !args.ownerPassword) {
    throw new Error('ujima init: --owner-password is required (use -p - to read it from stdin)');
  }
  if (!args.workspaceRoot) throw new Error('ujima init: --workspace is required');
}

export interface ProviderChoice {
  label: string;
  provider: string | null;
  needsKey: boolean;
}

export const PROVIDER_CHOICES: readonly ProviderChoice[] = [
  { label: 'Anthropic', provider: 'anthropic', needsKey: true },
  { label: 'OpenAI', provider: 'openai', needsKey: true },
  { label: 'Meta', provider: 'meta', needsKey: true },
  { label: 'DeepSeek', provider: 'deepseek', needsKey: true },
  { label: 'Ollama (local)', provider: 'ollama', needsKey: false },
  { label: 'Skip for now', provider: null, needsKey: false },
];

const DEFAULT_PROVIDER_CHOICE = PROVIDER_CHOICES.length;

/** Parse a menu answer ("" → default). Returns null for an invalid answer. */
export function parseProviderChoice(answer: string): ProviderChoice | null {
  const trimmed = answer.trim();
  const index = trimmed === '' ? DEFAULT_PROVIDER_CHOICE : Number(trimmed);
  if (!Number.isInteger(index) || index < 1 || index > PROVIDER_CHOICES.length) return null;
  return PROVIDER_CHOICES[index - 1] ?? null;
}

export interface PromptIO {
  ask(question: string): Promise<string>;
  askHidden(question: string): Promise<string>;
  print(line: string): void;
}

export interface InteractiveInitDeps {
  cwd: string;
  /** Override for tests; returns an error message or null. */
  projectFolderError?: (path: string) => string | null;
}

async function askRequired(io: PromptIO, question: string, emptyMessage: string): Promise<string> {
  for (;;) {
    const answer = (await io.ask(question)).trim();
    if (answer) return answer;
    io.print(emptyMessage);
  }
}

export async function askNewPassword(io: PromptIO, label = 'Password'): Promise<string> {
  for (;;) {
    const password = await io.askHidden(`${label} (min ${MIN_PASSWORD_LENGTH} characters): `);
    if (password.length < MIN_PASSWORD_LENGTH) {
      io.print(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      continue;
    }
    const confirm = await io.askHidden('Confirm password: ');
    if (confirm !== password) {
      io.print("Passwords didn't match. Try again.");
      continue;
    }
    return password;
  }
}

/** Fill every missing `ujima init` field by asking the user. Values given as flags are kept. */
export async function completeInitArgsInteractively(
  args: InitArgs,
  io: PromptIO,
  deps: InteractiveInitDeps,
): Promise<CompleteInitArgs> {
  const folderError = deps.projectFolderError ?? projectFolderError;

  const organizationName =
    args.organizationName ??
    (await askRequired(io, 'Organization name: ', 'Enter a name for your organization.'));
  const ownerName =
    args.ownerName ?? (await askRequired(io, 'Your name: ', 'Enter your name.'));

  let ownerEmail = args.ownerEmail;
  while (!ownerEmail) {
    const answer = (await io.ask('Email: ')).trim();
    if (isValidEmail(answer)) {
      ownerEmail = answer;
    } else {
      io.print('Enter a valid email address, like alex@example.com.');
    }
  }

  const ownerPassword = args.ownerPassword ?? (await askNewPassword(io));

  let workspaceRoot = args.workspaceRoot;
  while (!workspaceRoot) {
    const answer = (await io.ask(`Project folder [${deps.cwd}]: `)).trim();
    const candidate = resolve(deps.cwd, expandHome(answer || deps.cwd));
    const error = folderError(candidate);
    if (error) {
      io.print(`${error.charAt(0).toUpperCase()}${error.slice(1)}`);
    } else {
      workspaceRoot = candidate;
    }
  }

  const providerKeys = { ...args.providerKeys };
  if (Object.keys(providerKeys).length === 0) {
    io.print('Model provider:');
    PROVIDER_CHOICES.forEach((choice, i) => io.print(`  ${i + 1}) ${choice.label}`));
    let choice: ProviderChoice | null = null;
    while (!choice) {
      choice = parseProviderChoice(
        await io.ask(`Choose 1-${PROVIDER_CHOICES.length} [${DEFAULT_PROVIDER_CHOICE}]: `),
      );
      if (!choice) io.print(`Enter a number from 1 to ${PROVIDER_CHOICES.length}.`);
    }
    if (choice.provider && choice.needsKey) {
      const key = (await io.askHidden(`${choice.label} API key: `)).trim();
      if (key) {
        providerKeys[choice.provider] = key;
      } else {
        io.print('No key entered. You can add one later in Settings → Providers.');
      }
    } else if (choice.provider) {
      // Ollama does not validate keys; any non-empty value enables the provider.
      providerKeys[choice.provider] = 'ollama';
      io.print('Make sure Ollama is running (ollama serve) before you chat with agents.');
    }
  }

  return {
    ...args,
    organizationName,
    ownerName,
    ownerEmail,
    ownerPassword,
    workspaceRoot,
    providerKeys,
  };
}

/** Strip trailing newline characters from piped stdin (e.g. `echo "pass" | ...`). */
export function stripTrailingNewline(value: string): string {
  return value.replace(/[\r\n]+$/, '');
}
