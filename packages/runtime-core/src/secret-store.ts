import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

export interface SecretStore {
  /** Returns the keyRef. Pass one to replace the value stored under it. */
  write(value: string, keyRef?: string): string;
  read(keyRef: string): string | null;
  delete(keyRef: string): void;
}

/** Where the tokens of a connector sign-in are stored. */
export const connectorSignInKeyRef = (mcpServerId: string): string => `connector-sign-in-${mcpServerId}`;

export interface FileSecretStoreOptions {
  homeDir: string;
  subDir?: string;
}

const SECRET_FILE_MODE = 0o600;
const SECRET_DIR_MODE = 0o700;
const WORLD_READABLE_MASK = 0o077;
const ENFORCE_POSIX_SECRET_MODES = process.platform !== 'win32';

function assertPrivateMode(path: string, kind: 'directory' | 'file'): void {
  if (!ENFORCE_POSIX_SECRET_MODES) {
    return;
  }

  const stats = statSync(path);
  if ((stats.mode & WORLD_READABLE_MASK) !== 0) {
    const recommendedMode = kind === 'directory' ? '700' : '600';
    throw new Error(
      `secret store: ${kind} "${path}" is world- or group-readable. Refusing to operate. ` +
        `Run: chmod ${recommendedMode} "${path}"`,
    );
  }
}

export function createFileSecretStore(opts: FileSecretStoreOptions): SecretStore {
  const dir = resolve(opts.homeDir, opts.subDir ?? 'secrets');
  mkdirSync(dir, { recursive: true, mode: SECRET_DIR_MODE });

  try {
    assertPrivateMode(dir, 'directory');
  } catch (err) {
    if ((err as { code?: string }).code !== 'ENOENT') throw err;
  }

  function resolveKeyRef(keyRef: string): string {
    // keyRef is opaque; treat as filename only. Reject path separators to stop
    // caller from escaping the secrets dir.
    if (keyRef.includes('/') || keyRef.includes('\\') || keyRef.includes('..')) {
      throw new Error(`secret store: invalid keyRef "${keyRef}"`);
    }
    return join(dir, keyRef);
  }

  return {
    write(value: string, keyRef = randomUUID() as string): string {
      const filePath = resolveKeyRef(keyRef);
      writeFileSync(filePath, value, { encoding: 'utf8', mode: SECRET_FILE_MODE });
      if (ENFORCE_POSIX_SECRET_MODES) {
        // writeFileSync honors mode only on file creation; chmod is a
        // belt-and-braces fixup in case umask interferes.
        chmodSync(filePath, SECRET_FILE_MODE);
      }
      return keyRef;
    },
    read(keyRef: string): string | null {
      const filePath = resolveKeyRef(keyRef);
      if (!existsSync(filePath)) return null;
      assertPrivateMode(filePath, 'file');
      return readFileSync(filePath, 'utf8');
    },
    delete(keyRef: string): void {
      const filePath = resolveKeyRef(keyRef);
      if (existsSync(filePath)) unlinkSync(filePath);
    },
  };
}

export function createInMemorySecretStore(): SecretStore {
  const map = new Map<string, string>();
  return {
    write(value, keyRef = randomUUID()) {
      map.set(keyRef, value);
      return keyRef;
    },
    read(keyRef) {
      return map.get(keyRef) ?? null;
    },
    delete(keyRef) {
      map.delete(keyRef);
    },
  };
}
