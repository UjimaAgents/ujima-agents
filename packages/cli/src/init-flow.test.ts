import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assertRequiredInitFlags,
  completeInitArgsInteractively,
  isValidEmail,
  parseInitArgs,
  parseProviderChoice,
  projectFolderError,
  stripTrailingNewline,
  type PromptIO,
} from './init-flow.js';

const tmp = mkdtempSync(join(tmpdir(), 'ujima-init-'));
const aFile = join(tmp, 'file.txt');
writeFileSync(aFile, 'x');

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Scripted prompt IO: answers are consumed in order; printed lines are recorded. */
function scriptedIO(answers: string[], hidden: string[] = []): PromptIO & { printed: string[]; asked: string[] } {
  const printed: string[] = [];
  const asked: string[] = [];
  return {
    printed,
    asked,
    ask: async (q) => {
      asked.push(q);
      const next = answers.shift();
      if (next === undefined) throw new Error(`unexpected question: ${q}`);
      return next;
    },
    askHidden: async (q) => {
      asked.push(q);
      const next = hidden.shift();
      if (next === undefined) throw new Error(`unexpected hidden question: ${q}`);
      return next;
    },
    print: (line) => printed.push(line),
  };
}

describe('parseInitArgs', () => {
  it('accepts partial flags without throwing (prompts fill the rest)', () => {
    const args = parseInitArgs(['--name', 'Acme']);
    expect(args.organizationName).toBe('Acme');
    expect(args.ownerName).toBeUndefined();
  });

  it('treats -p - as a request to read the password', () => {
    const args = parseInitArgs(['-p', '-']);
    expect(args.promptPassword).toBe(true);
    expect(args.ownerPassword).toBeUndefined();
  });

  it('rejects a workspace that is a file', () => {
    expect(() => parseInitArgs(['--workspace', aFile])).toThrow(
      `ujima init: project folder is not a directory: ${aFile}`,
    );
  });

  it('rejects a workspace that does not exist', () => {
    expect(() => parseInitArgs(['-w', join(tmp, 'nope')])).toThrow(/project folder does not exist/);
  });

  it('accepts an existing directory', () => {
    expect(parseInitArgs(['-w', tmp]).workspaceRoot).toBe(tmp);
  });

  it('parses repeatable --provider flags', () => {
    const args = parseInitArgs(['--provider', 'openai=sk-1', '--provider', 'anthropic=sk-2']);
    expect(args.providerKeys).toEqual({ openai: 'sk-1', anthropic: 'sk-2' });
  });
});

describe('assertRequiredInitFlags (non-interactive)', () => {
  it('keeps the required-flag errors', () => {
    expect(() => assertRequiredInitFlags({ providerKeys: {}, promptPassword: false })).toThrow(
      'ujima init: --name is required',
    );
  });

  it('allows -p - in place of --owner-password', () => {
    expect(() =>
      assertRequiredInitFlags({
        organizationName: 'A',
        ownerName: 'B',
        ownerEmail: 'b@example.com',
        workspaceRoot: tmp,
        providerKeys: {},
        promptPassword: true,
      }),
    ).not.toThrow();
  });
});

describe('helpers', () => {
  it('validates emails', () => {
    expect(isValidEmail('alex@example.com')).toBe(true);
    expect(isValidEmail('alex@example')).toBe(false);
    expect(isValidEmail('not an email')).toBe(false);
  });

  it('strips trailing newlines from piped input', () => {
    expect(stripTrailingNewline('securepass123\n')).toBe('securepass123');
    expect(stripTrailingNewline('securepass123\r\n')).toBe('securepass123');
    expect(stripTrailingNewline('no-newline')).toBe('no-newline');
  });

  it('reports folder errors', () => {
    expect(projectFolderError(tmp)).toBeNull();
    expect(projectFolderError(aFile)).toMatch(/not a directory/);
  });

  it('parses provider menu choices with skip as default', () => {
    expect(parseProviderChoice('')?.provider).toBeNull();
    expect(parseProviderChoice('1')?.provider).toBe('anthropic');
    expect(parseProviderChoice('4')?.provider).toBe('ollama');
    expect(parseProviderChoice('9')).toBeNull();
    expect(parseProviderChoice('abc')).toBeNull();
  });
});

describe('completeInitArgsInteractively', () => {
  it('asks for every missing field and re-asks invalid answers', async () => {
    const io = scriptedIO(
      ['Acme', 'Alex', 'bad-email', 'alex@example.com', aFile, '', '7', '2'],
      ['short', 'longenough1', 'mismatch!!', 'longenough1', 'longenough1', 'sk-openai'],
    );
    const result = await completeInitArgsInteractively(
      { providerKeys: {}, promptPassword: false },
      io,
      { cwd: tmp },
    );
    expect(result).toMatchObject({
      organizationName: 'Acme',
      ownerName: 'Alex',
      ownerEmail: 'alex@example.com',
      ownerPassword: 'longenough1',
      workspaceRoot: tmp,
      providerKeys: { openai: 'sk-openai' },
    });
    expect(io.printed).toContain('Enter a valid email address, like alex@example.com.');
    expect(io.printed).toContain('Password must be at least 8 characters.');
    expect(io.printed).toContain("Passwords didn't match. Try again.");
    expect(io.printed.some((l) => l.includes('not a directory'))).toBe(true);
    expect(io.asked).toContain(`Project folder [${tmp}]: `);
  });

  it('skips prompts for values given as flags', async () => {
    const io = scriptedIO([], []);
    const result = await completeInitArgsInteractively(
      {
        organizationName: 'Acme',
        ownerName: 'Alex',
        ownerEmail: 'alex@example.com',
        ownerPassword: 'longenough1',
        workspaceRoot: tmp,
        providerKeys: { anthropic: 'sk-ant' },
        promptPassword: false,
      },
      io,
      { cwd: tmp },
    );
    expect(io.asked).toEqual([]);
    expect(result.providerKeys).toEqual({ anthropic: 'sk-ant' });
  });

  it('adds no provider key when the user skips', async () => {
    const io = scriptedIO(['5']);
    const result = await completeInitArgsInteractively(
      {
        organizationName: 'Acme',
        ownerName: 'Alex',
        ownerEmail: 'alex@example.com',
        ownerPassword: 'longenough1',
        workspaceRoot: tmp,
        providerKeys: {},
        promptPassword: false,
      },
      io,
      { cwd: tmp },
    );
    expect(result.providerKeys).toEqual({});
  });
});
