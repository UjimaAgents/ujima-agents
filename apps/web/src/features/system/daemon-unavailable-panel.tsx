import { ReloadButton } from "./reload-button";

const API_PORT = process.env.UJIMA_PORT ?? "7511";

export function DaemonUnavailablePanel() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-50 px-6 dark:bg-[#09090b]">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Ujima isn&apos;t running.</h1>
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm text-zinc-700 dark:text-zinc-300">
          <li>
            Start it in a terminal:{" "}
            <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono dark:bg-zinc-900">ujima start</code>
          </li>
          <li>Then reload this page.</li>
        </ol>
        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          Working in the monorepo? Run{" "}
          <code className="rounded bg-zinc-100 px-1 font-mono dark:bg-zinc-900">bun run dev</code> from the repo
          root instead. The web app expects the API on port {API_PORT}.
        </p>
        <div className="mt-6">
          <ReloadButton />
        </div>
      </div>
    </main>
  );
}
