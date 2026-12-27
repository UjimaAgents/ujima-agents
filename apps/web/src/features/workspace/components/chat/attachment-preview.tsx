"use client";

import { useEffect, useState } from "react";
import { Download, File, FileArchive, FileAudio, FileImage, FileText, FileVideo } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Tile } from "@/components/ui/parts";
import type { ChatMessageData } from "./chat-message";

export type Attachment = NonNullable<ChatMessageData["attachments"]>[number];

const ICONS = { image: FileImage, document: FileText, audio: FileAudio, video: FileVideo, archive: FileArchive };
const MAX_TEXT = 200_000;

/** The picture itself, or an icon for what has none. */
export function AttachmentTile({ attachment, organizationId }: { attachment: Attachment; organizationId: string }) {
  const [broken, setBroken] = useState(false);
  if (attachment.category !== "image" || broken) return <Tile icon={ICONS[attachment.category as keyof typeof ICONS] ?? File} />;
  return (
    // Same-origin attachment proxy; next/image does not apply cleanly to auth-cookie fetches.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={attachmentUrl(organizationId, attachment.id, true)}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
      className="size-10.5 shrink-0 rounded-[14px] bg-fill object-cover"
    />
  );
}

/** Opens a file inside the app. Only its download button saves it. */
export function AttachmentPreview({
  attachment,
  organizationId,
  onClose,
}: {
  attachment: Attachment | null;
  organizationId: string;
  onClose: () => void;
}) {
  if (!attachment) return null;
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={attachment.filename}
      contentClassName="max-w-4xl"
      actions={
        <a
          href={attachmentUrl(organizationId, attachment.id)}
          download={attachment.filename}
          aria-label="Download"
          title="Download"
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-mute hover:bg-fill hover:text-ink"
        >
          <Download className="size-5" aria-hidden="true" />
        </a>
      }
    >
      <Content key={attachment.id} attachment={attachment} organizationId={organizationId} />
    </Modal>
  );
}

function Content({ attachment, organizationId }: { attachment: Attachment; organizationId: string }) {
  const { category, mimeType, filename } = attachment;
  const url = attachmentUrl(organizationId, attachment.id);
  const [failed, setFailed] = useState(false);
  const fail = () => setFailed(true);

  if (failed) return <Note>This file could not be opened.</Note>;
  if (category === "image") {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={attachmentUrl(organizationId, attachment.id, true)}
        alt={filename}
        onError={fail}
        className="mx-auto max-h-[75vh] max-w-full rounded-field object-contain"
      />
    );
  }
  if (category === "audio") return <audio controls src={url} onError={fail} className="w-full" />;
  if (category === "video") return <video controls playsInline src={url} onError={fail} className="max-h-[75vh] w-full rounded-field bg-black" />;
  const kind = fetchedKind(mimeType);
  if (kind) return <Fetched url={url} kind={kind} filename={filename} onFail={fail} />;
  return <Note>This kind of file has no preview. Download it to open it.</Note>;
}

/** The server sends these as downloads, so a page of an agent never runs as a part of the app. Here they are only shown. */
function Fetched({ url, kind, filename, onFail }: { url: string; kind: "pdf" | "text"; filename: string; onFail: () => void }) {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    const request = new AbortController();
    let blobUrl: string | undefined;
    void (async () => {
      try {
        const response = await fetch(url, { signal: request.signal });
        if (!response.ok) throw new Error("Not available");
        const blob = await response.blob();
        if (request.signal.aborted) return;
        if (kind === "pdf") setShown((blobUrl = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }))));
        else {
          const text = await blob.text();
          if (!request.signal.aborted) setShown(text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n… Download the file to see the rest.` : text);
        }
      } catch {
        if (!request.signal.aborted) onFail();
      }
    })();
    return () => {
      request.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
    // A new file mounts this again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, kind]);

  if (shown === null) return <Note>Opening…</Note>;
  if (kind === "pdf") return <iframe src={shown} title={filename} className="h-[75vh] w-full rounded-field" />;
  return <pre className="rounded-field bg-fill p-4 font-mono text-small break-words whitespace-pre-wrap">{shown}</pre>;
}

function Note({ children }: { children: string }) {
  return <p className="py-10 text-center text-sub text-mute">{children}</p>;
}

export function fetchedKind(mimeType: string): "pdf" | "text" | null {
  const type = mimeType.split(";")[0]!.trim().toLowerCase();
  if (type === "application/pdf") return "pdf";
  return type.startsWith("text/") || /^application\/(.+\+)?(json|xml|yaml|x-yaml|javascript|sql|x-sh)$/.test(type) ? "text" : null;
}

export function attachmentUrl(organizationId: string, attachmentId: string, inline = false): string {
  return `/api/attachments/${encodeURIComponent(attachmentId)}${inline ? "/thumbnail" : ""}?organizationId=${encodeURIComponent(organizationId)}`;
}

export function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}
