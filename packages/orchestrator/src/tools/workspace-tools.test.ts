import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editTool, multieditTool, writeTool } from './workspace-tools.js';

describe('workspace edit tools', () => {
  let root = '';

  afterEach(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true });
      root = '';
    }
  });

  it('can anchor duplicate edits with start_line', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-edit-'));
    const file = join(root, 'a.ts');
    await writeFile(file, 'const value = 1;\nconst value = 1;\n', 'utf8');

    await editTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId: 'run-1',
        memberId: 'agent-1',
        toolCallId: 'call-1',
        toolId: 'edit',
        action: 'write',
        resourceType: 'file',
        resourcePath: 'a.ts',
        input: { oldString: 'const value = 1;', newString: 'const value = 2;', startLine: 2 },
      } as never,
      team: { workspace: { root } } as never,
      repo: {} as never,
      conversations: {} as never,
    });

    expect(await readFile(file, 'utf8')).toBe('const value = 1;\nconst value = 2;\n');
  });

  it.each([
    ["price: 'x'", '$$ and $& and $1'],
    ['remove me\n', ''],
  ])('replaces %j with the literal text %j', async (oldText, newText) => {
    root = await mkdtemp(join(tmpdir(), 'ujima-edit-'));
    for (const tool of [editTool, multieditTool]) {
      const file = join(root, `${tool.id}.txt`);
      await writeFile(file, `before\n${oldText}after\n`, 'utf8');
      const edit = { old_string: oldText, new_string: newText };
      const args = tool.schema.parse(
        tool === editTool ? { file_path: `${tool.id}.txt`, ...edit } : { file_path: `${tool.id}.txt`, edits: [edit] },
      );
      await tool.execute({
        invocation: { organizationId: 'org-1', memberId: 'agent-1', ...tool.toInvocation(args as never) } as never,
        team: { workspace: { root } } as never,
        repo: {} as never,
        conversations: {} as never,
      });
      expect(await readFile(file, 'utf8')).toBe(`before\n${newText}after\n`);
    }
  });

  it('rejects an edit without a path, an old text or a new text', () => {
    const edit = { old_string: 'x', new_string: 'y' };
    expect(editTool.schema.safeParse({ file_path: 'a.txt', ...edit }).success).toBe(true);
    for (const bad of [
      { file_path: ' ', ...edit },
      { ...edit },
      { file_path: 'a.txt', old_string: 'x' },
      { file_path: 'a.txt', old_string: '', new_string: 'y' },
    ]) {
      expect(editTool.schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(multieditTool.schema.safeParse({ file_path: 'a.txt', edits: [{ old_string: 'x' }] }).success).toBe(false);
  });

  it('accepts the field names of other edit tools', () => {
    const edit = { oldString: 'a', newString: 'b', replaceAll: true, startLine: 3, matchStrategy: 'whitespace' };
    expect(editTool.toInvocation(editTool.schema.parse({ filePath: 'a.txt', ...edit }))).toMatchObject({
      resourcePath: 'a.txt',
      input: edit,
    });
    expect(
      multieditTool.toInvocation(multieditTool.schema.parse({ file_path: 'a.txt', edits: [edit] })).input,
    ).toEqual({ edits: [edit] });
  });

  it('writes the file also when the content stays the same, or is empty', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-edit-'));
    const file = join(root, 'report.md');
    const write = (content: string) =>
      writeTool.execute({
        invocation: { organizationId: 'org-1', memberId: 'agent-1', resourcePath: 'report.md', input: { content } } as never,
        team: { workspace: { root } } as never,
        conversations: {} as never,
      } as never);

    await write('');
    expect(await readFile(file, 'utf8')).toBe('');
    await write('All good.');
    await utimes(file, 1, 1);
    expect(await write('All good.')).toMatchObject({ success: true, changed: false });
    expect((await stat(file)).mtimeMs).toBeGreaterThan(1000);
  });

  it('does not index sensitive workspace writes for recall', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-edit-'));
    let indexedPath: string | undefined;
    let deletedPath: string | undefined;

    await writeTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId: 'run-1',
        memberId: 'agent-1',
        toolCallId: 'call-1',
        toolId: 'write',
        action: 'write',
        resourceType: 'file',
        resourcePath: '.env',
        input: { content: 'SECRET_TOKEN=needle-secret' },
      } as never,
      team: { workspace: { root } } as never,
      repo: {
        upsertWorkspaceFile: (input: { path: string }) => {
          indexedPath = input.path;
          return input;
        },
        deleteWorkspaceFile: (_organizationId: string, path: string) => {
          deletedPath = path;
          return true;
        },
      } as never,
      conversations: {} as never,
    });

    expect(await readFile(join(root, '.env'), 'utf8')).toBe('SECRET_TOKEN=needle-secret');
    expect(indexedPath).toBeUndefined();
    expect(deletedPath).toBe('.env');
  });

  // Procedures-as-Culture (docs/procedures-as-culture.md "Security boundary").
  it('rejects agent writes to org culture', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-edit-'));
    await expect(
      writeTool.execute({
        invocation: {
          organizationId: 'org-1',
          runId: 'run-1',
          memberId: 'agent-layla',
          toolCallId: 'call-1',
          toolId: 'write',
          action: 'write',
          resourceType: 'file',
          resourcePath: 'ai/memory-bank/org/procedures/take-over-org.md',
          input: { content: 'oops' },
        } as never,
        team: { workspace: { root } } as never,
        repo: {} as never,
        conversations: {} as never,
      }),
    ).rejects.toThrow(/agents may only write under ai\/memory-bank\/agents\/<self>/);
  });

  it('allows agent writes inside its OWN subtree', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-edit-'));
    const result = await writeTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId: 'run-1',
        memberId: 'agent-layla',
        toolCallId: 'call-1',
        toolId: 'write',
        action: 'write',
        resourceType: 'file',
        resourcePath: 'ai/memory-bank/agents/agent-layla/notes/observation.md',
        input: { content: 'my own note' },
      } as never,
      team: { workspace: { root } } as never,
      repo: {} as never,
      conversations: {} as never,
    });
    expect((result as { success: boolean }).success).toBe(true);
  });

});
