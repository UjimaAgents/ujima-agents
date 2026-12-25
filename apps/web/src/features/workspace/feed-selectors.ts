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

export function countMessageAttachments(messages: ChatMessageData[]): number {
  let count = 0;
  for (const message of messages) {
    count += message.attachments?.length ?? 0;
  }
  return count;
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
