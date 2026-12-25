import { WorkflowRunView } from "@/features/workflows/workflow-run-view";
import { getServerBootstrap } from "@/server/ujima-daemon";

export default async function WorkflowRunPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, bootstrap] = await Promise.all([params, getServerBootstrap().catch(() => null)]);
  return <WorkflowRunView runId={id} organizationId={bootstrap?.organization?.id} />;
}
