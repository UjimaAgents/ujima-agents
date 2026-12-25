#!/usr/bin/env bun
/**
 * Print homebrew/ujima.rb with this release's version and checksums filled in.
 *
 * TARBALLS_DIR is the folder with the ujima-*.sha256 files that
 * assemble-platform-tarballs.ts writes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSha256 } from './generate-winget-manifest.ts';
import { readDistributionPackage } from './lib/package.ts';
import { DIST_OUT_DIR, REPO_ROOT } from './lib/paths.ts';

export function buildFormula(template: string, version: string, tarballsDir: string): string {
  const arm64 = readSha256(version, 'darwin-arm64', tarballsDir);
  const x64 = readSha256(version, 'darwin-x64', tarballsDir);
  const formula = template
    .replace(/version "[^"]*"/, `version "${version}"`)
    .replace('PLACEHOLDER_DARWIN_ARM64', arm64)
    .replace('PLACEHOLDER_DARWIN_X64', x64);
  if (![`version "${version}"`, arm64, x64].every((value) => formula.includes(value))) {
    throw new Error('homebrew/ujima.rb must keep its version line and both PLACEHOLDER checksums');
  }
  return formula;
}

if (import.meta.main) {
  const template = readFileSync(join(REPO_ROOT, 'homebrew/ujima.rb'), 'utf8');
  const tarballsDir = process.env.TARBALLS_DIR ?? join(DIST_OUT_DIR, 'platform-tarballs');
  process.stdout.write(buildFormula(template, readDistributionPackage().version, tarballsDir));
}
