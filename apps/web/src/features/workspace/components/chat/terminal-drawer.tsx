"use client";

import { SidePanel } from "@/components/ui/frame";
import { BackgroundShellJobPane } from "./background-shell-job-pane";
import type { ActiveJob } from "../../workspace-store";

interface TerminalDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  jobs: ActiveJob[];
  organizationId: string;
}

export function TerminalDrawer({
  isOpen,
  onClose,
  jobs,
  organizationId,
}: TerminalDrawerProps) {
  if (!isOpen) return null;

  return (
    <SidePanel title="Terminals" onClose={onClose}>
      {jobs.length === 0 ? <p className="text-sub font-bold">No commands are running.</p> : null}
      {jobs.map((job) => (
        <BackgroundShellJobPane
          key={`${job.runId}:${job.jobId}`}
          className="shrink-0"
          cwd={job.cwd}
          commandLine={job.commandLine}
          runId={job.runId}
          jobId={job.jobId}
          organizationId={organizationId}
        />
      ))}
      <p className="text-sub text-mute">A command that keeps running stays here until you or the agent stops it.</p>
    </SidePanel>
  );
}
