import { useEffect, useEffectEvent, useState } from "react";
import { Camera, MousePointer2 } from "lucide-react";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Row, Tile } from "@/components/ui/parts";
import { clientFetchJson } from "@/lib/client-api";
import { useWorkspaceStore } from "../../workspace-store";

interface Access {
  available: boolean;
  granted: boolean;
  pictures: boolean;
}

export const readAccess = (organizationId: string) =>
  clientFetchJson<Access>(`/api/computer/access?organizationId=${encodeURIComponent(organizationId)}`).catch(() => null);

/** Whether macOS lets agents use apps. When nobody can tell, the agent goes on and says itself what is missing. */
export async function hasComputerAccess(organizationId: string): Promise<boolean> {
  const access = await readAccess(organizationId);
  return !access?.available || access.granted;
}

/** What macOS allows now. Looks again every two seconds until both switches are on. */
export function useComputerAccess(organizationId: string): Access | null {
  const [access, setAccess] = useState<Access | null>(null);
  const done = access && (!access.available || (access.granted && access.pictures));
  useEffect(() => {
    if (done) return;
    let closed = false;
    const look = () => void readAccess(organizationId).then((next) => next && !closed && setAccess(next));
    look();
    const id = window.setInterval(look, 2000);
    return () => {
      closed = true;
      window.clearInterval(id);
    };
  }, [organizationId, done]);
  return access;
}

/** The two switches of macOS, each with a button to its list. */
export function ComputerAccessRows({ organizationId, access }: { organizationId: string; access: Access | null }) {
  const [error, setError] = useState("");
  const openList = (what: "apps" | "pictures") => {
    setError("");
    clientFetchJson<Access>(
      "/api/computer/access",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId, what }) },
      "Unable to open System Settings.",
    ).catch((reason: Error) => setError(reason.message));
  };
  return (
    <>
      <Group label="Access to apps on this Mac">
        {(
          [
            { what: "apps", icon: MousePointer2, name: "Accessibility", use: "To read windows, press and type", on: access?.granted },
            { what: "pictures", icon: Camera, name: "Screen Recording", use: "To see the window of an app", on: access?.pictures },
          ] as const
        ).map(({ what, icon, name, use, on }) => (
          <Row
            key={what}
            leading={<Tile icon={icon} />}
            primary={name}
            secondary={use}
            badge={on ? <Chip tone="good">On</Chip> : null}
            actions={
              on || !access ? null : (
                <Button size="sm" onClick={() => openList(what)}>
                  Switch on
                </Button>
              )
            }
          />
        ))}
      </Group>
      {error ? <Notice kind="bad" title={error} className="mt-4" /> : null}
    </>
  );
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
  const access = useComputerAccess(organizationId);
  const granted = useEffectEvent(onGranted);
  const complete = !!access?.granted && access.pictures;
  useEffect(() => {
    if (complete) granted();
  }, [complete]);

  return (
    <Modal isOpen onClose={onClose} title="macOS asks you once">
      <div className="mb-5 flex items-center gap-4.5">
        <AgentFace name={agent.name} index={agentIndex(members, agent.id)} state="waiting" size={52} />
        <p>
          Switch on <strong>Ujima</strong> in both lists. I start on my own as soon as you are done.
        </p>
      </div>
      <ComputerAccessRows organizationId={organizationId} access={access} />
      {access?.granted && !complete ? (
        <Button kind="ghost" size="sm" className="mt-4" onClick={onGranted}>
          Go on without pictures
        </Button>
      ) : null}
    </Modal>
  );
}
