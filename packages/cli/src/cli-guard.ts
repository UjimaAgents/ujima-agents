export const MIN_NODE_MAJOR = 20;

/** Message to show when the running Node.js is too old, or null when it is supported. */
export function nodeVersionError(version: string = process.versions.node): string | null {
  const major = Number.parseInt(version.replace(/^v/, '').split('.')[0] ?? '', 10);
  if (Number.isFinite(major) && major >= MIN_NODE_MAJOR) return null;
  return `Ujima needs Node.js ${MIN_NODE_MAJOR} or newer (you have v${version.replace(/^v/, '')}). Install from https://nodejs.org`;
}

/** Prefix errors with "ujima:" exactly once — command errors already carry "ujima <cmd>:". */
export function formatCliError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return /^ujima\b/.test(message) ? message : `ujima: ${message}`;
}
