import { useEffect, useEffectEvent, useState } from "react";
import { MousePointer2 } from "lucide-react";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Group, Row, Tile } from "@/components/ui/parts";
import { clientFetchJson } from "@/lib/client-api";
import { useWorkspaceStore } from "../../workspace-store";

type Access = { available: boolean; granted: boolean };

/** Whether macOS lets agents use apps. When nobody can tell, the agent goes on and says itself what is missing. */
export async function hasComputerAccess(organizationId: string): Promise<boolean> {
  const access = await clientFetchJson<Access>(`/api/computer/access?organizationId=${encodeURIComponent(organizationId)}`).catch(() => null);
  return !access?.available || access.granted;
}

/** Shown when a person allows an app and macOS does not yet. It goes on by itself when the person switched Ujima on. */
export function ComputerAccessDialog({
  organizationId,
  agent,
  onClose,
  onGranted,
}: {
  organizationId: string;
  agent: { id?: string; name: string };
  onClose: () => void;
  onGranted: () => void;
}) {
  const members = useWorkspaceStore((state) => state.members);
  const [error, setError] = useState("");
  const granted = useEffectEvent(onGranted);

  useEffect(() => {
    let closed = false;
    const id = window.setInterval(async () => {
      if (!(await hasComputerAccess(organizationId)) || closed) return;
      closed = true;
      granted();
    }, 2000);
    return () => {
      closed = true;
      window.clearInterval(id);
    };
  }, [organizationId]);

  const openList = () => {
    setError("");
    clientFetchJson<Access>(
      "/api/computer/access",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId }) },
      "Unable to open System Settings.",
    ).catch((reason: Error) => setError(reason.message));
  };

  return (
    <Modal isOpen onClose={onClose} title="macOS asks you once">
      <div className="mb-5 flex items-center gap-4.5">
        <AgentFace name={agent.name} index={agentIndex(members, agent.id)} state="waiting" size={52} />
        <p>
          Switch on <strong>Ujima</strong> in the list. I start on my own as soon as you are done.
        </p>
      </div>
      <Group>
        <Row
          leading={<Tile icon={MousePointer2} />}
          primary="Accessibility"
          secondary="To read windows and press buttons"
          actions={
            <Button size="sm" onClick={openList}>
              Open the list
            </Button>
          }
        />
      </Group>
      {error ? <Notice kind="bad" title={error} className="mt-4" /> : null}
    </Modal>
  );
}
