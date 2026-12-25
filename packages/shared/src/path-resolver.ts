import { existsSync } from 'fs';
import { realpath } from 'fs/promises';
import { isAbsolute, relative, resolve, sep } from 'path';
import { realPathOf } from './workspace-paths.js';
import { formatPathEscapeError, type PathEscapeReason } from './path-escape.js';

export const ERR_PATH_ESCAPE = 'ERR_PATH_ESCAPE';

export class PathEscapeError extends Error {
  readonly code = ERR_PATH_ESCAPE;
  readonly requested: string;
  readonly resolved: string;
  readonly root: string;
  readonly scopePaths: readonly string[];
  readonly reason: PathEscapeReason;
  constructor(params: {
    requested: string;
    resolved: string;
    root: string;
    scopePaths: readonly string[];
    reason: PathEscapeReason;
  }) {
    super(formatPathEscapeError(params));
    this.name = 'PathEscapeError';
    this.requested = params.requested;
    this.resolved = params.resolved;
    this.root = params.root;
    this.scopePaths = params.scopePaths;
    this.reason = params.reason;
  }
}

export interface PathResolveOptions {
  root: string;
  scopePaths?: readonly string[];
  enforceRoleScopes?: boolean;
}

export interface PathResolver {
  resolve(requested: string): Promise<string>;
  readonly root: string;
  readonly scopePaths: readonly string[];
}

export async function createRoleScopedPathResolver(
  root: string,
  scopePaths: readonly string[],
): Promise<PathResolver> {
  return createPathResolver({ root, scopePaths, enforceRoleScopes: true });
}

export async function createPathResolver(opts: PathResolveOptions): Promise<PathResolver> {
  if (!isAbsolute(opts.root)) {
    throw new Error(`PathResolver root must be absolute, got "${opts.root}"`);
  }
  const enforceRoleScopes = opts.enforceRoleScopes ?? true;
  const declaredRoot = resolve(opts.root);
  const realRoot = await realpath(opts.root);
  const scopePaths: string[] = [];
  const scopeBoundaryPaths: string[] = [];
  for (const sp of opts.scopePaths ?? []) {
    const candidate = remapCandidateToRealRoot(
      isAbsolute(sp) ? sp : resolve(realRoot, sp),
      declaredRoot,
      realRoot,
    );
    const resolvedScope = resolveCandidatePath(candidate);
    if (
      !withinRoot(realRoot, resolvedScope.targetPath) ||
      !withinRoot(realRoot, resolvedScope.boundaryPath)
    ) {
      throw new Error(`scope path "${sp}" is outside workspace root "${realRoot}"`);
    }
    scopePaths.push(resolvedScope.targetPath);
    scopeBoundaryPaths.push(resolvedScope.boundaryPath);
  }

  return {
    root: realRoot,
    scopePaths,
    async resolve(requested: string): Promise<string> {
      const candidate = remapCandidateToRealRoot(
        isAbsolute(requested) ? requested : resolve(realRoot, requested),
        declaredRoot,
        realRoot,
      );
      const resolved = resolveCandidatePath(candidate);
      if (
        !withinRoot(realRoot, resolved.targetPath) ||
        !withinRoot(realRoot, resolved.boundaryPath)
      ) {
        throw new PathEscapeError({
          requested,
          resolved: resolved.boundaryPath,
          root: realRoot,
          scopePaths,
          reason: 'workspace',
        });
      }
      if (
        enforceRoleScopes &&
        !scopePaths.some(
          (sp, index) =>
            withinRoot(sp, resolved.targetPath) &&
            withinRoot(scopeBoundaryPaths[index] ?? sp, resolved.boundaryPath),
        )
      ) {
        throw new PathEscapeError({
          requested,
          resolved: resolved.boundaryPath,
          root: realRoot,
          scopePaths,
          reason: 'scope',
        });
      }
      return resolved.targetPath;
    },
  };
}

function remapCandidateToRealRoot(candidate: string, declaredRoot: string, realRoot: string): string {
  if (withinRoot(realRoot, candidate)) {
    return candidate;
  }
  if (!withinRoot(declaredRoot, candidate)) {
    return candidate;
  }
  return resolve(realRoot, relative(declaredRoot, candidate));
}

function withinRoot(root: string, path: string): boolean {
  if (path === root) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return path.startsWith(prefix);
}

function resolveCandidatePath(path: string): { targetPath: string; boundaryPath: string } {
  const boundaryPath = realPathOf(path);
  return { targetPath: existsSync(path) ? boundaryPath : path, boundaryPath };
}
