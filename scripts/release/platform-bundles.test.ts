import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePackagedRuntimeDir } from '../../packages/cli/src/runtime-paths.ts';
import { copyArtifacts } from './assemble-platform-tarballs.ts';
import { buildFormula } from './generate-homebrew-formula.ts';

// These tests run under Node and never start a shell command.
vi.mock('bun', () => ({ $: undefined }));

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ujima-bundle-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(path: string, content = '', mode?: number) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, { mode });
}

describe('platform bundle', () => {
  const triple = 'aarch64-apple-darwin';
  const bundle = () => join(dir, 'staging/ujima');

  beforeEach(() => {
    write('dist/cli.js');
    write('dist/manifest.json', '{}');
    write('dist/runtime/api/main.js');
    write('dist/runtime/web/server.js');
    for (const tool of ['rg', 'fd']) {
      write(`dist/runtime/api/bin/${tool}/${triple}/${tool}`);
      write(`dist/runtime/api/bin/${tool}/x86_64-pc-windows-msvc/${tool}.exe`);
    }
    for (const mac of [triple, 'x86_64-apple-darwin']) write(`dist/runtime/api/bin/computer/${mac}/Ujima.app/Contents/MacOS/Ujima`);
  });

  it('puts the runtime where the CLI looks for it, with only this platform\'s tools', () => {
    copyArtifacts(join(dir, 'staging'), triple, join(dir, 'dist'));

    const runtime = resolvePackagedRuntimeDir(join(bundle(), 'cli'));
    expect(runtime).toBe(join(bundle(), 'cli/runtime'));
    expect(existsSync(join(runtime!, 'web/server.js'))).toBe(true);
    expect(existsSync(join(runtime!, 'api/bin/rg', triple))).toBe(true);
    expect(existsSync(join(runtime!, 'api/bin/rg/x86_64-pc-windows-msvc'))).toBe(false);
    expect(readdirSync(join(runtime!, 'api/bin/computer'))).toEqual([triple]);
  });

  it('has the helper to use Mac apps on a Mac only', () => {
    copyArtifacts(join(dir, 'staging'), 'x86_64-pc-windows-msvc', join(dir, 'dist'));
    expect(existsSync(join(bundle(), 'cli/runtime/api/bin/computer'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('starts through a link and keeps the user\'s data folder', () => {
    copyArtifacts(join(dir, 'staging'), triple, join(dir, 'dist'));
    write('staging/ujima/node/bin/node', '#!/bin/sh\necho "$UJIMA_HOME $*"\n', 0o755);
    symlinkSync(join(bundle(), 'ujima'), join(dir, 'linked'));

    const output = execFileSync(join(dir, 'linked'), ['start'], {
      env: { ...process.env, UJIMA_HOME: '/data' },
      encoding: 'utf8',
    });
    expect(output.trim()).toBe(`/data ${join(bundle(), 'cli/cli.js')} start`);
  });

  it('stops when the build lacks a part', () => {
    rmSync(join(dir, 'dist/runtime'), { recursive: true });
    expect(() => copyArtifacts(join(dir, 'staging'), triple, join(dir, 'dist'))).toThrow();
  });
});

describe('Homebrew formula', () => {
  const template = 'version "0.0.0"\nsha256 "PLACEHOLDER_DARWIN_ARM64"\nsha256 "PLACEHOLDER_DARWIN_X64"\n';
  const arm64 = 'a'.repeat(64);
  const x64 = 'b'.repeat(64);

  beforeEach(() => {
    write('ujima-1.2.3-darwin-arm64.tar.gz.sha256', `${arm64}\n`);
    write('ujima-1.2.3-darwin-x64.tar.gz.sha256', x64);
  });

  it('carries the release version and checksums', () => {
    expect(buildFormula(template, '1.2.3', dir)).toBe(`version "1.2.3"\nsha256 "${arm64}"\nsha256 "${x64}"\n`);
  });

  it('refuses a missing or broken checksum, and a template without placeholders', () => {
    expect(() => buildFormula('version "0.0.0"', '1.2.3', dir)).toThrow('PLACEHOLDER');
    write('ujima-1.2.3-darwin-x64.tar.gz.sha256', 'PLACEHOLDER_DARWIN_X64');
    expect(() => buildFormula(template, '1.2.3', dir)).toThrow('Not a SHA256 checksum');
    expect(() => buildFormula(template, '9.9.9', dir)).toThrow('not found');
  });
});
