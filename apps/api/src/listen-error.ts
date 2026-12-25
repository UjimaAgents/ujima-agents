/**
 * Plain-language copy for the bind failures users actually hit when starting
 * the daemon. Returns null for anything else so the caller keeps the normal
 * fatal path (with stack) for genuine bugs.
 */
export function describeListenError(error: unknown, port: number): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'EADDRINUSE') {
    return (
      `✗ Port ${port} is already in use. Is Ujima already running? ` +
      `Try: ujima stop — or use another port: UJIMA_PORT=8080 ujima start`
    );
  }
  if (code === 'EACCES') {
    return (
      `✗ Permission denied to listen on port ${port}. ` +
      `Ports below 1024 need elevated privileges — use another port: UJIMA_PORT=8080 ujima start`
    );
  }
  return null;
}
