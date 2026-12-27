// Builds the helper for the `computer` tool. Only a Mac with Apple's compiler can, and only a Mac can use it.
// `bun native/computer/build.ts all` builds it for both kinds of Mac, for a release.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const all = process.argv.includes('all');
const triples = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' } as const;

if (process.platform !== 'darwin' || spawnSync('xcrun', ['--find', 'swiftc']).status !== 0) {
  if (process.platform === 'darwin') {
    console.warn('No Swift compiler: agents cannot use Mac apps in this build. Run `xcode-select --install` to change that.');
    if (all) process.exit(1);
  }
  process.exit(0);
}
for (const [arch, triple] of Object.entries(triples)) {
  if (!all && arch !== process.arch) continue;
  const contents = join(import.meta.dirname, '../../bin/computer', triple, 'Ujima.app/Contents');
  // macOS ties its permission to the exact program, so a new one without a change would only lose it.
  const built = join(contents, 'MacOS/Ujima');
  const changed = Math.max(...['main.swift', 'Info.plist', 'Ujima.icns', 'build.ts'].map((file) => statSync(join(import.meta.dirname, file)).mtimeMs));
  if (!all && existsSync(built) && statSync(built).mtimeMs > changed) continue;
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources'), { recursive: true });
  copyFileSync(join(import.meta.dirname, 'Ujima.icns'), join(contents, 'Resources/Ujima.icns'));
  copyFileSync(join(import.meta.dirname, 'Info.plist'), join(contents, 'Info.plist'));
  const target = `${arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx13.0`;
  const { status } = spawnSync(
    'xcrun',
    ['swiftc', '-O', '-swift-version', '5', '-target', target, join(import.meta.dirname, 'main.swift'), '-o', built],
    { stdio: 'inherit' },
  );
  if (status !== 0) process.exit(1);
}
