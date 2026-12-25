import { createTwoFilesPatch } from 'diff';
import { z } from 'zod';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { WorkspaceFileSchema } from '@ujima/shared';
import { resolveBinaryPath, SED_BINARY } from './binary-resolver.js';
import { assertWorkspaceBoundary } from '@ujima/shared/workspace';
import { isSensitiveWorkspacePath } from '@ujima/shared/workspace-file-filters';
import type { ApiRepository } from '../services/repository-reader.js';
import type { OrchestratorTool, ToolExecutionContext } from './types.js';
import { readWindowValue } from './window-utils.js';
import {
  isAgentRestrictedProcedurePath,
  isProceduresPath,
} from '../utils/procedures.js';

/**
 * Bet 4 — workspace-files FTS index. Every successful `write` /
 * `edit` / `multiedit` UPSERTs the post-edit body into the
 * `workspace_files` table; the FTS5 triggers from migration 026
 * keep the search index in lockstep. Best-effort — index failures
 * never block the on-disk write because the filesystem is the
 * system of record, the index is just an accelerator for
 * `channel.recall(scope: 'files')`.
 *
 * Channel attribution: pulled from `invocation.threadId` via the
 * threads table when present. A wake-run on a non-channel thread
 * (DM, self-channel) leaves channelId undefined — that's fine, the
 * recall path is org-scoped not channel-scoped today.
 */
function indexWorkspaceWrite(
  ctx: ToolExecutionContext,
  workspacePath: string,
  body: string,
): void {
  const repo: ApiRepository | undefined = ctx.repo;
  if (!repo?.upsertWorkspaceFile) return;
  try {
    if (isSensitiveWorkspacePath(workspacePath)) {
      repo.deleteWorkspaceFile?.(ctx.invocation.organizationId, workspacePath);
      return;
    }
    if (isProceduresPath(ctx.team.workspace.root, workspacePath)) {
      repo.deleteWorkspaceFile?.(ctx.invocation.organizationId, workspacePath);
      return;
    }
    const channelId = ctx.invocation.threadId
      ? repo.getThread(ctx.invocation.organizationId, ctx.invocation.threadId)?.channelId
      : undefined;
    repo.upsertWorkspaceFile(
      WorkspaceFileSchema.parse({
        organizationId: ctx.invocation.organizationId,
        path: workspacePath,
        body,
        writtenBy: ctx.invocation.memberId,
        channelId,
        sizeBytes: body.length,
        updatedAt: new Date().toISOString(),
      }),
    );
  } catch {
    // Best-effort — never break a real write because the index
    // path errored. Larger-than-cap bodies are truncated inside
    // upsertWorkspaceFile; schema parse failures here log nothing
    // (the disk write already succeeded, we're indexing post-facto).
  }
}

// Hard cap for any single view (used as the schema's `limit.max`).
// Read windows MUST stay bounded so cached prefixes don't balloon —
// `messages` replays every prior tool result on every step, so a
// careless full-file read multiplies its cost across the run.
const VIEW_MAX_LIMIT = 1000;
// Default window when neither `lines` nor `limit` is provided.
// Tuned to a single screenful of code (≈ one focus area). Agents
// that need more should ask explicitly via `lines: "1-400"` or
// page through with `offset`/`limit`.
const VIEW_DEFAULT_LIMIT = 200;
const VIEW_MAX_BYTES = 200 * 1024;

// Only `file_path` is exposed in the model-facing JSON schema.
// Models don't see `resourcePath` because exposing the alias let
// Gemini pattern-match it onto unrelated tools (channel.post,
// channel.dm) and trip `additionalProperties: false`.
const FilePathSchema = z.string().trim().min(1).describe('Workspace file path.');

/** Models that learned other edit tools send `oldString`. Accepted, but not advertised. */
function snakeCaseKeys(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), item]),
  );
}

const EditFields = {
  old_string: z.string().min(1).describe('Exact text to replace.'),
  new_string: z.string().describe('New text. Empty deletes the old text.'),
  replace_all: z.boolean().default(false),
  start_line: z.number().int().min(1).optional().describe('Line near the intended match, when the text occurs more than once.'),
  match_strategy: z.enum(['exact', 'whitespace']).default('exact').describe('whitespace ignores spacing differences. Use it only when exact fails.'),
};
const EditItemSchema = z.object(EditFields);
const EditSchema = z.preprocess(snakeCaseKeys, z.object({ file_path: FilePathSchema, ...EditFields }));
const MultiEditSchema = z.object({
  file_path: FilePathSchema,
  edits: z.array(z.preprocess(snakeCaseKeys, EditItemSchema)).min(1),
});

function toEditInput(edit: z.infer<typeof EditItemSchema>) {
  return {
    oldString: edit.old_string,
    newString: edit.new_string,
    replaceAll: edit.replace_all,
    startLine: edit.start_line,
    matchStrategy: edit.match_strategy,
  };
}

const ViewSchema = z.object({
  file_path: FilePathSchema,
  lines: z
    .string()
    .optional()
    .describe('Line range: "120-200", "300-" or "42". Overrides offset and limit.'),
  offset: z.number().int().min(1).default(1),
  limit: z
    .number()
    .int()
    .min(1)
    .max(VIEW_MAX_LIMIT)
    .default(VIEW_DEFAULT_LIMIT),
}).superRefine((value, ctx) => {
  if (value.lines !== undefined && parseLinesRange(value.lines) === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lines'],
      message: 'lines must be a 1-based range like "1-100", "120-", or "42"',
    });
  }
});

const WriteSchema = z.object({
  file_path: FilePathSchema,
  content: z.string().max(VIEW_MAX_BYTES),
});

export const viewTool: OrchestratorTool<typeof ViewSchema> = {
  id: 'view',
  schema: ViewSchema,
  toInvocation: (args) => ({
    action: 'read',
    resourceType: 'file',
    resourcePath: args.file_path,
    input: {
      lines: args.lines,
      offset: args.offset,
      limit: args.limit,
    },
  }),
  execute: async ({ invocation, team }) => {
    if (!invocation.resourcePath) {
      throw new Error('file_path is required (the workspace file path)');
    }

    const resolved = resolveWorkspacePath(team.workspace.root, invocation.resourcePath);
    const resource = await stat(resolved);
    if (resource.isDirectory()) {
      throw new Error('view only supports files, not directories');
    }
    if (resource.size > VIEW_MAX_BYTES) {
      throw new Error(`File is too large (${resource.size} bytes). Maximum size is ${VIEW_MAX_BYTES} bytes`);
    }

    const linesRaw = invocation.input?.lines;
    const linesRange = typeof linesRaw === 'string' ? parseLinesRange(linesRaw) : null;
    const offset = linesRange
      ? linesRange.offset
      : readWindowValue(invocation.input?.offset, 1);
    const limit = Math.min(
      linesRange
        ? linesRange.limit
        : readWindowValue(invocation.input?.limit, VIEW_DEFAULT_LIMIT),
      VIEW_MAX_LIMIT,
    );
    const windowText = await readFileLineWindow(resolved, offset, limit);

    return {
      type: 'file' as const,
      path: resolved,
      offset,
      limit,
      content: numberedWindow(windowText, offset, limit),
    };
  },
};

// ── Write Tool ────────────────────────────────────────────────────

export const writeTool: OrchestratorTool<typeof WriteSchema> = {
  id: 'write',
  schema: WriteSchema,
  toInvocation: (args) => ({
    action: 'write',
    resourceType: 'file',
    resourcePath: args.file_path,
    input: {
      content: args.content,
    },
  }),
  execute: async (ctx) => {
    const { invocation, team } = ctx;
    if (!invocation.resourcePath) {
      throw new Error('file_path is required (the workspace file path)');
    }
    assertAgentWritePermitted(team.workspace.root, invocation.memberId, invocation.resourcePath);

    const resolved = resolveWorkspacePath(team.workspace.root, invocation.resourcePath);
    const before = await readExistingText(resolved);
    const after = String(invocation.input?.content ?? '');
    const changed = before !== after;

    // Also with the same content: a workflow tells by the file's time that its step wrote the output.
    await mkdir(dirname(resolved), { recursive: true });
    await writeFile(resolved, after, 'utf8');
    indexWorkspaceWrite(ctx, invocation.resourcePath, after);
    return {
      success: true,
      changed,
      path: resolved,
      ...(changed && { diff: createPatch(invocation.resourcePath, before, after) }),
    };
  },
};

export const editTool: OrchestratorTool<typeof EditSchema> = {
  id: 'edit',
  schema: EditSchema,
  toInvocation: (args) => ({
    action: 'write',
    resourceType: 'file',
    resourcePath: args.file_path,
    input: toEditInput(args),
  }),
  execute: (ctx) => applyEdits(ctx, [ctx.invocation.input]),
};

export const multieditTool: OrchestratorTool<typeof MultiEditSchema> = {
  id: 'multiedit',
  schema: MultiEditSchema,
  toInvocation: (args) => ({
    action: 'write',
    resourceType: 'file',
    resourcePath: args.file_path,
    input: { edits: args.edits.map(toEditInput) },
  }),
  execute: (ctx) => applyEdits(ctx, ctx.invocation.input?.edits),
};

async function applyEdits(ctx: ToolExecutionContext, edits: unknown): Promise<unknown> {
  const { invocation, team } = ctx;
  if (!invocation.resourcePath) {
    throw new Error('file_path is required (the workspace file path)');
  }
  assertAgentWritePermitted(team.workspace.root, invocation.memberId, invocation.resourcePath);

  const resolved = resolveWorkspacePath(team.workspace.root, invocation.resourcePath);
  const before = await readExistingText(resolved);
  let after = before;
  for (const edit of (Array.isArray(edits) ? edits : []) as Record<string, unknown>[]) {
    after = applyEdit(after, String(edit.oldString ?? ''), String(edit.newString ?? ''), {
      replaceAll: edit.replaceAll === true,
      startLine: typeof edit.startLine === 'number' ? edit.startLine : undefined,
      matchStrategy: edit.matchStrategy === 'whitespace' ? 'whitespace' : 'exact',
    });
  }

  if (after === before) {
    return {
      success: true,
      changed: false,
      path: resolved,
    };
  }

  await mkdir(dirname(resolved), { recursive: true });
  await writeFile(resolved, after, 'utf8');
  indexWorkspaceWrite(ctx, invocation.resourcePath, after);
  return {
    success: true,
    changed: true,
    path: resolved,
    diff: createPatch(invocation.resourcePath, before, after),
  };
}

function resolveWorkspacePath(workspaceRoot: string, resourcePath: string): string {
  return assertWorkspaceBoundary(workspaceRoot, resourcePath);
}

export function assertAgentWritePermitted(workspaceRoot: string, memberId: string, resourcePath: string): void {
  if (isAgentRestrictedProcedurePath(workspaceRoot, memberId, resourcePath)) {
    throw new Error(
      'agents may only write under ai/memory-bank/agents/<self>/. Use procedure add for your own procedures; ask a human to change org/channel culture.',
    );
  }
}

async function readExistingText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return '';
    throw error;
  }
}

// Parses the `lines` shorthand on `view` ("1-100", "120-", "42").
// Returns null on any malformed input so the schema can surface a
// validation error instead of silently falling back to the default
// window — silent fallback would let an agent type "100-200ish" and
// re-read the whole file without noticing.
async function readFileLineWindow(filePath: string, offset: number, limit: number): Promise<string> {
  const endLine = offset + limit - 1;
  try {
    const bin = resolveBinaryPath(SED_BINARY, 'SED_BIN_PATH');
    return await new Promise<string>((resolve, reject) => {
      execFile(bin, ['-n', `${offset},${endLine}p`, filePath], { maxBuffer: VIEW_MAX_BYTES }, (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout);
      });
    });
  } catch {
    const content = await readFile(filePath, 'utf8');
    const lines = content.split(/\r?\n/);
    const start = Math.max(offset - 1, 0);
    return lines.slice(start, start + limit).join('\n');
  }
}

function parseLinesRange(input: string): { offset: number; limit: number } | null {
  const trimmed = input.trim();
  const match = /^(\d+)(?:-(\d*))?$/.exec(trimmed);
  if (!match) return null;
  const start = Number(match[1]);
  if (!Number.isInteger(start) || start < 1) return null;
  const endRaw = match[2];
  if (endRaw === undefined) return { offset: start, limit: 1 };
  if (endRaw === '') return { offset: start, limit: VIEW_DEFAULT_LIMIT };
  const end = Number(endRaw);
  if (!Number.isInteger(end) || end < start) return null;
  return { offset: start, limit: end - start + 1 };
}

function numberedWindow(windowContent: string, offset: number, limit: number): string {
  let lines = windowContent.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '' && windowContent.includes('\n')) {
    lines = lines.slice(0, -1);
  }
  const endLine = lines.length > 0 ? offset + lines.length - 1 : offset;
  const width = String(Math.max(endLine, offset)).length;
  const numbered = lines.map((line, index) => `${String(offset + index).padStart(width, ' ')} | ${line}`);
  if (lines.length >= limit) {
    numbered.push('');
    numbered.push(`(File has more lines. Use offset to read beyond line ${endLine})`);
  }
  return numbered.join('\n');
}

function applyEdit(
  content: string,
  oldString: string,
  newString: string,
  options: { replaceAll: boolean; startLine?: number; matchStrategy: 'exact' | 'whitespace' },
): string {
  if (oldString.length === 0) {
    if (content.length === 0) {
      return newString;
    }
    throw new Error('old_string cannot be empty for an existing file');
  }

  if (options.matchStrategy === 'whitespace') {
    return applyWhitespaceEdit(content, oldString, newString, options);
  }

  const occurrences = countOccurrences(content, oldString);
  if (options.replaceAll) {
    if (occurrences === 0) {
      throw new Error('old_string was not found. Use view/grep to copy exact text, or set match_strategy="whitespace" for whitespace-only drift.');
    }
    return content.split(oldString).join(newString);
  }

  if (options.startLine && occurrences > 1) {
    const match = closestExactMatch(content, oldString, options.startLine);
    if (match) {
      return content.slice(0, match.index) + newString + content.slice(match.index + oldString.length);
    }
  }

  if (occurrences !== 1) {
    throw new Error(
      occurrences === 0
        ? 'old_string was not found. Use view/grep to copy exact text, or set match_strategy="whitespace" for whitespace-only drift.'
        : 'old_string matched multiple locations. Pass start_line near the intended match or replace_all=true.',
    );
  }
  // A function, because a string replacement expands `$$`, `$&` and `$1`.
  return content.replace(oldString, () => newString);
}

function applyWhitespaceEdit(
  content: string,
  oldString: string,
  newString: string,
  options: { replaceAll: boolean; startLine?: number },
): string {
  if (oldString.trim().length === 0) {
    throw new Error('match_strategy="whitespace" requires at least one non-whitespace character in old_string');
  }
  const pattern = whitespacePattern(oldString);
  const flags = options.replaceAll ? 'g' : '';
  const regex = new RegExp(pattern, flags);
  const matches = [...content.matchAll(new RegExp(pattern, 'g'))];
  if (matches.length === 0) {
    throw new Error('old_string was not found, even with match_strategy="whitespace"');
  }
  if (options.replaceAll) {
    return content.replace(regex, () => newString);
  }
  const match = options.startLine
    ? closestRegexMatch(content, matches, options.startLine)
    : matches.length === 1 ? matches[0] : undefined;
  if (!match?.index && match?.index !== 0) {
    throw new Error('old_string matched multiple locations. Pass start_line near the intended match or replace_all=true.');
  }
  return content.slice(0, match.index) + newString + content.slice(match.index + match[0].length);
}

function whitespacePattern(value: string): string {
  return value
    .trim()
    .split(/\s+/)
    .map(escapeRegex)
    .join('\\s+');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function closestExactMatch(content: string, oldString: string, startLine: number): { index: number } | undefined {
  const matches: { index: number; distance: number }[] = [];
  let index = content.indexOf(oldString);
  while (index !== -1) {
    matches.push({ index, distance: Math.abs(lineNumberAt(content, index) - startLine) });
    index = content.indexOf(oldString, index + oldString.length);
  }
  return matches.sort((a, b) => a.distance - b.distance)[0];
}

function closestRegexMatch(content: string, matches: RegExpMatchArray[], startLine: number): RegExpMatchArray | undefined {
  return matches
    .filter((match): match is RegExpMatchArray & { index: number } => typeof match.index === 'number')
    .sort((a, b) => Math.abs(lineNumberAt(content, a.index) - startLine) - Math.abs(lineNumberAt(content, b.index) - startLine))[0];
}

function lineNumberAt(content: string, index: number): number {
  return content.slice(0, index).split(/\r?\n/).length;
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = 0;
  while (index !== -1) {
    index = haystack.indexOf(needle, index);
    if (index === -1) break;
    count += 1;
    index += needle.length;
  }
  return count;
}

function createPatch(filePath: string, before: string, after: string): string {
  return createTwoFilesPatch(filePath, filePath, before, after, '', '', { context: 3 });
}
// EOF
