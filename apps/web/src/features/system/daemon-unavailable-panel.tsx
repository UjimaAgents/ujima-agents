import { CopyCommand } from "./copy-command";
import { FaceRow } from "./face-row";
import { ReloadButton } from "./reload-button";

const API_PORT = process.env.UJIMA_PORT ?? "7511";

export function DaemonUnavailablePanel() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-ground px-4 py-8 text-center text-ink">
      <FaceRow size={72} />
      <div>
        <h1 className="text-hero">Ujima is not running</h1>
        <p className="mt-1.5 text-mute">Your team sleeps until you start it. Nothing is lost.</p>
      </div>
      <div className="flex w-full max-w-120 flex-col gap-4 rounded-panel bg-card p-6 text-left shadow-card">
        <h2 className="font-extrabold">Start it in a terminal</h2>
        <CopyCommand command="ujima start" />
        <ReloadButton />
        <p className="text-small text-mute">
          In the source folder, run <code className="rounded-md bg-tint px-1.5 py-0.5 font-mono text-label text-accent-ink">bun run dev</code>{" "}
          instead. Ujima uses port {API_PORT}.
        </p>
      </div>
    </main>
  );
}
