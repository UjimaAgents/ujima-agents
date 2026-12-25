"use client";

import { useMemo, useState } from "react";
import {
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
} from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Tile } from "@/components/ui/parts";
import type { ChatMessageData } from "./chat-message";

type Attachment = NonNullable<ChatMessageData["attachments"]>[number];

const ICONS = { image: FileImage, document: FileText, audio: FileAudio, video: FileVideo, archive: FileArchive };

export function AttachmentGrid({
  attachments,
  organizationId,
}: {
  attachments?: ChatMessageData["attachments"];
  organizationId: string;
}) {
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const images = useMemo(
    () => attachments?.filter((attachment) => attachment.category === "image") ?? [],
    [attachments],
  );
  const others = useMemo(
    () => attachments?.filter((attachment) => attachment.category !== "image") ?? [],
    [attachments],
  );
  const activeImage = images.find((attachment) => attachment.id === activeImageId) ?? null;

  if (!organizationId || !attachments?.length) return null;

  return (
    <div className="space-y-2">
      {images.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {images.map((attachment) => (
            <button
              key={attachment.id}
              type="button"
              onClick={() => setActiveImageId(attachment.id)}
              className="overflow-hidden rounded-field border border-line bg-card hover:border-accent"
            >
              {/* Same-origin attachment proxy; next/image does not apply cleanly to auth-cookie fetches. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={attachmentUrl(organizationId, attachment.id, true)}
                alt={attachment.filename}
                className="h-40 w-full object-cover"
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
            />
          ))}
        </div>
      ) : null}

      <Modal
        isOpen={activeImage !== null}
        onClose={() => setActiveImageId(null)}
        title={activeImage?.filename ?? ""}
        contentClassName="max-w-4xl"
      >
        {activeImage ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={attachmentUrl(organizationId, activeImage.id, true)}
              alt={activeImage.filename}
              className="mx-auto max-h-[70vh] max-w-full rounded-field object-contain"
            />
            <p className="mt-2 text-small text-mute">{formatBytes(activeImage.sizeBytes)}</p>
          </>
        ) : null}
      </Modal>
    </div>
  );
}

function AttachmentCard({
  attachment,
  organizationId,
}: {
  attachment: Attachment;
  organizationId: string;
}) {
  const url = attachmentUrl(organizationId, attachment.id);
  const box = "rounded-field border border-line bg-card p-3 text-ink";
  const header = (
    <div className="flex min-w-0 items-center gap-3">
      <Tile icon={attachment.category in ICONS ? ICONS[attachment.category as keyof typeof ICONS] : File} />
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
    <a href={url} target="_blank" rel="noreferrer" className={`block hover:border-accent ${box}`}>
      {header}
    </a>
  );
}

function attachmentUrl(organizationId: string, attachmentId: string, thumbnail = false): string {
  return `/api/attachments/${encodeURIComponent(attachmentId)}${thumbnail ? "/thumbnail" : ""}?organizationId=${encodeURIComponent(organizationId)}`;
}

function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}
