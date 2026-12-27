import { WorkflowRunView } from "@/features/workflows/workflow-run-view";

export default async function WorkflowRunPage({ params }: { params: Promise<{ id: string }> }) {
  return <WorkflowRunView runId={(await params).id} />;
}
