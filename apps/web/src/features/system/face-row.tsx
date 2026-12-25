import { AgentFace, type FaceState } from "@/components/ui/agent-face";

/** Four faces for the pages outside the workspace, where there is no team to show yet. */
export function FaceRow({ state = "idle", size }: { state?: FaceState; size: number }) {
  return (
    <div aria-hidden="true" className="flex gap-2.5 md:gap-3.5">
      {[0, 1, 2, 3].map((index) => (
        <AgentFace key={index} name="Agent" index={index} state={state} size={size} />
      ))}
    </div>
  );
}
