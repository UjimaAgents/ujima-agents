import type { ActivityEvent, RunState } from "@ujima/shared/browser";
import type { ChatMessageData } from "./components/chat";

export function isSidebarActivityEvent(event: ActivityEvent): boolean {
  return event.type !== "channel_message" && event.type !== "thread_message" && event.type !== "run_chunk";
}

export function isLiveRun(run: RunState): boolean {
  return (
    run.status === "queued" ||
    run.status === "running" ||
    run.status === "waiting_for_approval" ||
    run.status === "waiting_for_input"
  );
}

export function countSemanticActivityEvents(activity: ActivityEvent[]): number {
  let count = 0;
  for (const event of activity) {
    if (isSidebarActivityEvent(event)) count += 1;
  }
  return count;
}

export function countMessageAttachments(messages: ChatMessageData[]): number {
  let count = 0;
  for (const message of messages) {
    count += message.attachments?.length ?? 0;
  }
  return count;
}

export function buildTabCounts(input: {
  activityCount?: number;
  approvals: { status: string }[];
  attachmentCount?: number;
  messages?: ChatMessageData[];
  runs: RunState[];
}) {
  let approvals = 0;
  let tasks = 0;
  for (const approval of input.approvals) {
    if (approval.status === "pending") approvals += 1;
  }
  for (const run of input.runs) {
    if (isLiveRun(run)) tasks += 1;
  }
  const files =
    input.attachmentCount ??
    (input.messages ? countMessageAttachments(input.messages) : 0);
  return {
    approvals,
    tasks,
    activity: input.activityCount ?? 0,
    files,
  };
}

export function collectConversationAttachments(messages: ChatMessageData[]) {
  const attachments: {
    id: string;
    filename: string;
    mimeType: string;
    category: NonNullable<ChatMessageData["attachments"]>[number]["category"];
    sizeBytes: number;
    messageName: string;
    messageTime: string;
    messageId: string;
  }[] = [];
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      attachments.push({
        ...attachment,
        messageName: message.name,
        messageTime: message.time,
        messageId: message.id,
      });
    }
  }
  return attachments;
}
