import path from 'path';
import { existsSync, readlinkSync, realpathSync } from 'fs';
import { RoleScopesSchema, type RoleScopes } from './org-schemas.js';

export function normalizeWorkspaceRoot(root: string, baseDirectory = process.cwd()): string {
  return path.resolve(baseDirectory, root);
}

export function isPathInsideRoot(root: string, candidatePath: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidatePath);
  const relative = path.relative(normalizedRoot, normalizedCandidate);

  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The path with every link followed and every name as the disk spells it, also for a file that does not exist yet.
 * A link to a missing file counts too: writing to it creates the file it names.
 */
export function realPathOf(file: string): string {
  try {
    return realpathSync.native(file);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  const parent = path.dirname(file);
  if (parent === file) return file;
  const realParent = realPathOf(parent);
  const real = path.join(realParent, path.basename(file));
  let target: string;
  try {
    target = readlinkSync(real);
  } catch {
    return real; // Not a link.
  }
  return realPathOf(path.resolve(realParent, target));
}

export function canonicalWorkspacePath(workspaceRoot: string, candidatePath: string): string {
  return realPathOf(path.resolve(workspaceRoot, candidatePath));
}

export function isPathWithinScope(
  workspaceRoot: string,
  scopePath: string,
  resourcePath: string,
): boolean {
  const normalizedScope = canonicalWorkspacePath(workspaceRoot, scopePath);
  const normalizedResource = canonicalWorkspacePath(workspaceRoot, resourcePath);
  return isPathInsideRoot(normalizedScope, normalizedResource);
}

export function resolveWorkspacePath(root: string, relativePath = '.'): string {
  const normalizedRoot = path.resolve(root);
  const resolvedPath = path.resolve(normalizedRoot, relativePath);

  if (!isPathInsideRoot(normalizedRoot, resolvedPath)) {
    throw new Error(`Path "${relativePath}" escapes workspace root "${normalizedRoot}"`);
  }

  return resolvedPath;
}

export function normalizeRoleScopes(roleScopes: RoleScopes = {}, root: string): RoleScopes {
  const normalizedRoot = path.resolve(root);
  const parsedRoleScopes = RoleScopesSchema.parse(roleScopes);

  return Object.fromEntries(
    Object.entries(parsedRoleScopes).map(([roleName, scopes]) => [
      roleName,
      scopes.map((scope) => resolveWorkspacePath(normalizedRoot, scope)),
    ]),
  );
}

export function assertWorkspaceBoundary(root: string, candidatePath: string): string {
  const normalizedRoot = path.resolve(root);
  const resolvedCandidate = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(normalizedRoot, candidatePath);
  if (!existsSync(normalizedRoot)) {
    if (!isPathInsideRoot(normalizedRoot, resolvedCandidate)) {
      throw new Error(`Path "${candidatePath}" escapes workspace root "${normalizedRoot}"`);
    }

    return resolvedCandidate;
  }

  const realRoot = realPathOf(normalizedRoot);
  const realCandidate = realPathOf(resolvedCandidate);
  if (!isPathInsideRoot(realRoot, realCandidate)) {
    throw new Error(`Path "${candidatePath}" escapes workspace root "${realRoot}"`);
  }
  return realCandidate;
}

export const DEFAULT_GENERAL_CHANNEL = Object.freeze({
  id: 'general',
  name: 'general',
  kind: 'general' as const,
  topic: '',
  memberIds: [] as string[],
});
