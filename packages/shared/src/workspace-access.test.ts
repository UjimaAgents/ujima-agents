import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPathResolver } from './path-resolver.js';
import { resolveWorkspaceAccess } from './workspace-access.js';
import { isSensitiveWorkspacePath } from './workspace-file-filters.js';
import { assertWorkspaceBoundary } from './workspace-paths.js';

describe('resolveWorkspaceAccess', () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('uses the same hard scope decision for reads and writes', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-access-'));
    await mkdir(join(root, 'apps', 'web'), { recursive: true });
    await writeFile(join(root, 'apps', 'web', 'index.ts'), 'ok');

    expect(resolveWorkspaceAccess({
      workspaceRoot: root,
      roleScopes: ['apps/web'],
      resourcePath: join(root, 'apps', 'web', 'index.ts'),
      operation: 'read',
    }).allowed).toBe(true);
    expect(resolveWorkspaceAccess({
      workspaceRoot: root,
      roleScopes: ['apps/web'],
      resourcePath: join(root, 'README.md'),
      operation: 'write',
    })).toMatchObject({ allowed: false });
  });

  it('refuses a link to a file outside that does not exist yet', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'ujima-access-')));
    const workspace = join(root, 'work');
    await mkdir(workspace);
    await symlink('../outside.txt', join(workspace, 'direct'));
    await symlink('direct', join(workspace, 'chained'));
    await symlink('../outside', join(workspace, 'folder'));
    await symlink('inside.txt', join(workspace, 'harmless'));
    const resolver = await createPathResolver({ root: workspace });

    for (const name of ['direct', 'chained', 'folder/new.txt']) {
      const resourcePath = join(workspace, name);
      expect(() => assertWorkspaceBoundary(workspace, name), name).toThrow(/escapes workspace root/);
      expect(resolveWorkspaceAccess({ workspaceRoot: workspace, roleScopes: ['.'], resourcePath, operation: 'write' }), name)
        .toMatchObject({ allowed: false });
      await expect(resolver.resolve(name), name).rejects.toThrow();
    }
    expect(assertWorkspaceBoundary(workspace, 'harmless')).toBe(join(workspace, 'inside.txt'));
    expect(assertWorkspaceBoundary(workspace, 'a/b/new.txt')).toBe(join(workspace, 'a/b/new.txt'));
  });

  it.each(['.env', '.ENV.local', 'app/.AWS/credentials', 'ID_RSA', 'cert.PEM'])('keeps %s private', (path) => {
    expect(isSensitiveWorkspacePath(path)).toBe(true);
  });

  it('denies file access when a role has no declared scope', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-access-'));
    expect(resolveWorkspaceAccess({
      workspaceRoot: root,
      roleScopes: [],
      resourcePath: root,
      operation: 'read',
    })).toMatchObject({ allowed: false });
  });
});
