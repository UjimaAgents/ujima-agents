"use client";

import { useMemo, useState } from "react";
import type { ChatMessageData } from "./chat-message";
import { AttachmentPreview, AttachmentTile, attachmentUrl, formatBytes, type Attachment } from "./attachment-preview";

export function AttachmentGrid({
  attachments,
  organizationId,
  alignEnd = false,
}: {
  attachments?: ChatMessageData["attachments"];
  organizationId: string;
  /** Under a message of the person, which stands on the right. */
  alignEnd?: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const images = useMemo(
    () => attachments?.filter((attachment) => attachment.category === "image") ?? [],
    [attachments],
  );
  const others = useMemo(
    () => attachments?.filter((attachment) => attachment.category !== "image") ?? [],
    [attachments],
  );

  if (!organizationId || !attachments?.length) return null;

  return (
    <div className="space-y-2">
      {images.length > 0 ? (
        <div className={`flex flex-wrap gap-2 ${alignEnd ? "justify-end" : ""}`}>
          {images.map((attachment) => (
            <button
              key={attachment.id}
              type="button"
              onClick={() => setOpenId(attachment.id)}
              className="max-w-full overflow-hidden rounded-field border border-line bg-card hover:border-accent"
            >
              {/* Same-origin attachment proxy; next/image does not apply cleanly to auth-cookie fetches. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={attachmentUrl(organizationId, attachment.id, true)}
                alt={attachment.filename}
                className="h-48 w-auto min-w-24 max-w-full object-cover"
                loading="lazy"
              />
            </button>
          ))}
        </div>
      ) : null}

      {others.length > 0 ? (
        <div className="space-y-2">
          {others.map((attachment) => (
            <AttachmentCard
              key={attachment.id}
              attachment={attachment}
              organizationId={organizationId}
              onOpen={() => setOpenId(attachment.id)}
            />
          ))}
        </div>
      ) : null}

      <AttachmentPreview
        attachment={attachments.find((attachment) => attachment.id === openId) ?? null}
        organizationId={organizationId}
        onClose={() => setOpenId(null)}
      />
    </div>
  );
}

function AttachmentCard({
  attachment,
  organizationId,
  onOpen,
}: {
  attachment: Attachment;
  organizationId: string;
  onOpen: () => void;
}) {
  const url = attachmentUrl(organizationId, attachment.id);
  const box = "rounded-field border border-line bg-card p-3 text-ink";
  const header = (
    <div className="flex min-w-0 items-center gap-3">
      <AttachmentTile attachment={attachment} organizationId={organizationId} />
      <div className="min-w-0">
        <p className="truncate text-small font-bold">{attachment.filename}</p>
        <p className="text-label text-mute">{formatBytes(attachment.sizeBytes)}</p>
      </div>
    </div>
  );

  if (attachment.category === "audio" || attachment.category === "video") {
    return (
      <div className={`space-y-2 ${box}`}>
        {header}
        {attachment.category === "audio" ? (
          <audio controls className="w-full">
            <source src={url} type={attachment.mimeType} />
          </audio>
        ) : (
          <video controls className="w-full rounded-[14px] bg-black" playsInline>
            <source src={url} type={attachment.mimeType} />
          </video>
        )}
      </div>
    );
  }

  return (
    <button type="button" onClick={onOpen} className={`block w-full text-left hover:border-accent ${box}`}>
      {header}
    </button>
  );
}
