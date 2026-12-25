import { resolve } from 'node:path';

interface ShellScopeSource {
  input: Record<string, unknown>;
  resourcePath?: string;
}

export interface NormalizedShellScope {
  cwd?: string;
  command?: string;
  args?: string[];
  operation?: string;
  job_id?: string;
  input?: string;
}

export function buildShellApprovalScope(source: ShellScopeSource): string {
  return `shell:${JSON.stringify(normalizeShellScope(source))}`;
}

export function normalizeShellScope(source: ShellScopeSource): NormalizedShellScope {
  const input = source.input ?? {};
  
  if (input.operation && input.operation !== 'execute') {
    return {
      operation: input.operation as string,
      job_id: input.job_id as string | undefined,
      // What is typed into a program can be a command, so a person must see and approve that text.
      ...(input.operation === 'send_input' ? { input: String(input.input ?? '') } : {}),
    };
  }

  const cwd = typeof input.cwd === 'string' ? input.cwd : source.resourcePath ?? '';
  const command = typeof input.command === 'string' ? input.command : '';
  const args = Array.isArray(input.args) ? input.args.map((arg) => String(arg)) : [];
  if (!isShellText(args)) return { cwd, command, args };

  // One plain command reads the same as an argument list. Anything else keeps its
  // full text, so a grant for it can match nothing but that text.
  const text = [command, ...args].join(' ');
  const commands = splitShellText(text, cwd);
  const only = commands?.length === 1 && !commands[0]?.expands ? commands[0] : undefined;
  return only ? toScope(only) : { cwd, command: text };
}

/**
 * The commands that each need a grant before a chain or pipe may run without asking.
 * Empty when the text cannot be split with confidence.
 */
export function shellCommandScopes(
  source: ShellScopeSource,
): { approvalScope: string; familyOnly: boolean }[] {
  const { cwd, command, args } = normalizeShellScope(source);
  if (args || !command) return [];
  return (splitShellText(command, cwd ?? '') ?? []).map((part) => ({
    approvalScope: `shell:${JSON.stringify(toScope(part))}`,
    // The shell rewrites these words, so an exact grant for the same characters is not enough.
    familyOnly: part.expands,
  }));
}

interface ShellCommand {
  cwd: string;
  words: string[];
  /** Has an unquoted `*`, `?`, `[` or `~`. */
  expands: boolean;
}

function toScope({ cwd, words: [command = '', ...args] }: ShellCommand): NormalizedShellScope {
  return args.length ? { cwd, command, args } : { cwd, command };
}

/** The shell tool runs an argument list without a shell, except on Windows. */
function isShellText(args: string[]): boolean {
  return args.length === 0 || process.platform === 'win32';
}

/** These change what a later command in the same text means. */
const CHANGES_SHELL =
  /^(?:cd|pushd|popd|export|unset|alias|hash|set|eval|source|\.|exec|trap|read|declare|typeset|local|readonly)$/;

const SHELL_TOKEN = new RegExp(
  [
    '(?<space>[ \\t]+)',
    '(?<separator>&&|\\|\\||[;|\\n])\\s*',
    // Output that goes nowhere or to the other stream. Any other redirect can write a file.
    '(?<=^|[\\s;|&])(?<redirect>\\d?>&\\d|\\d?>[ \\t]*/dev/null)(?=[\\s;|&]|$)',
    "'(?<single>[^']*)'",
    '"(?<double>(?:[^"\\\\$`]|\\\\[^\\n])*)"',
    '\\\\(?<escaped>[^\\n])',
    '(?<glob>[*?~[\\]])',
    '(?<plain>[^\\s\'"\\\\$`&|;<>(){}#!*?~[\\]]+)',
  ].join('|'),
  'y',
);

/**
 * Splits shell text into its commands. Returns null for anything that could hide
 * another command or change the meaning of one: substitution, subshells, background
 * jobs, file redirects, assignments, comments and open quotes.
 */
export function splitShellText(
  text: string,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): ShellCommand[] | null {
  if (platform === 'win32') return splitWindowsText(text, cwd);

  const commands: ShellCommand[] = [];
  const separators: string[] = [];
  let current: ShellCommand = { cwd, words: [], expands: false };
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) current.words.push(word);
    word = undefined;
  };

  const source = text.trim();
  SHELL_TOKEN.lastIndex = 0;
  while (SHELL_TOKEN.lastIndex < source.length) {
    const token = SHELL_TOKEN.exec(source)?.groups;
    if (!token) return null;
    if (token.space !== undefined) endWord();
    else if (token.redirect !== undefined) endWord();
    else if (token.separator !== undefined) {
      endWord();
      commands.push(current);
      separators.push(token.separator);
      current = { cwd, words: [], expands: false };
    } else {
      // The program itself must be spelled out.
      if (token.glob !== undefined && !current.words.length) return null;
      current.expands ||= token.glob !== undefined;
      word =
        (word ?? '') +
        (token.double?.replace(/\\(["\\$`])/g, '$1') ??
          token.single ?? token.escaped ?? token.glob ?? token.plain);
    }
  }
  endWord();
  if (current.words.length || separators.at(-1) !== ';') commands.push(current);

  // `cd folder && ...`: the rest runs in that folder, or not at all.
  const [program, folder, ...extra] = commands[0]?.words ?? [];
  if (
    program === 'cd' &&
    folder &&
    !folder.startsWith('-') &&
    !extra.length &&
    !commands[0]?.expands &&
    separators[0] === '&&' &&
    separators.every((separator) => separator === '&&' || separator === '|')
  ) {
    commands.shift();
    for (const command of commands) command.cwd = cwd ? resolve(cwd, folder) : folder;
  }

  const readable = commands.every(
    ({ words: [program] }) =>
      program &&
      !/^\w+\+?=/.test(program) &&
      (commands.length === 1 || !CHANGES_SHELL.test(program)),
  );
  return readable && commands.length ? commands : null;
}

/** cmd.exe has its own quoting and expansion, so only one command of plain words is trusted. */
function splitWindowsText(text: string, cwd: string): ShellCommand[] | null {
  const words = text.match(/"[^"%!^&|<>()\r\n]*"|[^\s"]+/g) ?? [];
  const plain = /^(?:[ \t]*(?:"[^"%!^&|<>()\r\n]*"|[\w./:=\\@,+-]+)(?=[ \t]|$))+[ \t]*$/.test(text);
  return plain ? [{ cwd, words: words.map(unquoteToken), expands: false }] : null;
}

/** Splits on spaces and quotes only. Use it to look at words, never to decide an approval. */
export function parseCommandText(commandText: string): { cwd?: string; command: string; args: string[] } | null {
  const tokens = tokenizeCommand(commandText);
  if (!tokens.length) return null;
  if (tokens[0] === 'cd' && tokens[1] && tokens[2] === '&&' && tokens[3]) {
    return { cwd: tokens[1], command: tokens[3], args: tokens.slice(4) };
  }
  const [command, ...args] = tokens;
  if (!command) return null;
  return { command, args };
}

function tokenizeCommand(commandText: string): string[] {
  const tokens = commandText.match(/'[^']*'|"([^"\\]|\\.)*"|\S+/g) ?? [];
  return tokens.map(unquoteToken);
}

function unquoteToken(token: string): string {
  if (token.length >= 2 && token.startsWith("'") && token.endsWith("'")) {
    return token.slice(1, -1);
  }
  if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) {
    return token
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return token;
}
