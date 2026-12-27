import { WorkflowEditor } from "@/features/workflows/workflow-editor";

export default async function WorkflowEditorPage({ params }: { params: Promise<{ id: string }> }) {
  return <WorkflowEditor workflowId={(await params).id} />;
}
