"use client";

import { useRouter } from "next/navigation";
import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { settingsHref } from "@/features/settings/shared/settings-pages";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  ChartColumn,
  Clock,
  Copy,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Flag,
  Folder,
  ListTodo,
  Loader2,
  Mic,
  Paperclip,
  Square,
  Trash2,
  Workflow,
  Zap,
  X,
} from "lucide-react";
import { AttachmentSchema, type AttachmentCategory } from "@ujima/shared/browser";
import {
  ASSET_REF_PATTERN,
  decodeAssetReference,
} from "@ujima/shared/browser";
import { MemberFace } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { ReasoningChoice } from "@/features/workspace/hooks/use-reasoning-choice";
import { roleTitle } from "@/features/team/role-title";
import { useFaceState } from "../../hooks/use-face-state";
import { useWorkspaceStore } from "../../workspace-store";
import type { ChatMessageData } from "./chat-message";
import { MarkdownInline } from "../markdown";
import { useComposerVoiceInput } from "./use-composer-voice-input";
import { VoiceInputWaves } from "./voice-input-waves";
import type { ConversationMessageMetadata } from "../../conversation-transport";
import { clientFetchJson } from "@/lib/client-api";
import { useIsHydrated } from "@/lib/use-is-hydrated";

const assetKinds = ["file", "folder", "mcp", "skill", "task", "culture", "workflow"] as const;
type AssetMentionKind = (typeof assetKinds)[number];
type NamedAssetKind = Exclude<AssetMentionKind, "file" | "folder">;

export interface MentionSuggestion {
  id: string;
  name: string;
  detail?: string;
  kind?: "member" | AssetMentionKind;
  path?: string;
}

type SlashMenuOption = (typeof SLASH_COMMANDS)[number];

export interface ComposerPrefill {
  content: string;
  nonce: number;
  keepDraft?: boolean;
  attachments?: ChatMessageData["attachments"];
}

interface UploadedAttachment {
  id: string;
  filename: string;
  mimeType: string;
  category: AttachmentCategory;
  sizeBytes: number;
  previewUrl?: string;
  uploading?: boolean;
}

const COMPOSER_DRAFT_PREFIX = "ujima.composerDraft.";

function readComposerDraft(key: string | undefined): { content: string; attachments: UploadedAttachment[] } {
  if (!key) return { content: "", attachments: [] };
  try {
    const value = JSON.parse(window.sessionStorage.getItem(`${COMPOSER_DRAFT_PREFIX}${key}`) ?? "null") as {
      content?: unknown;
      attachments?: unknown;
    } | null;
    const attachments = Array.isArray(value?.attachments)
      ? value.attachments.filter((item): item is UploadedAttachment =>
          Boolean(item && typeof item === "object" && typeof (item as UploadedAttachment).id === "string" && !(item as UploadedAttachment).uploading),
        )
      : [];
    return { content: typeof value?.content === "string" ? value.content : "", attachments };
  } catch {
    return { content: "", attachments: [] };
  }
}

interface MentionTrigger {
  start: number;
  end: number;
  query: string;
}

export type ComposerCommand = "summarize" | "clear" | "goal" | "schedule" | "usage";
type ThreadCommand = Exclude<ComposerCommand, "goal" | "schedule" | "usage">;

const SLASH_COMMANDS = [
  { command: "goal", description: "Turn messages into goals with tasks, until you turn it off", Icon: Flag },
  { command: "schedule", description: "Send the next message on a schedule", Icon: Clock },
  { command: "summarize", description: "Shorten the conversation and keep the last messages", Icon: Copy },
  { command: "clear", description: "Hide the older messages and keep one summary", Icon: Trash2 },
  { command: "usage", description: "See the tokens that your agents used", Icon: ChartColumn },
] as const;
/** One word after a slash is a command, and never a message for the agents. */
const LOOKS_LIKE_COMMAND = /^\/[a-z][\w-]*$/i;

function getExactSlashCommandDefinition(value: string) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/")) return null;
  const command = (trimmed.split(/\s/, 1)[0] ?? "").slice(1).toLowerCase();
  return SLASH_COMMANDS.find((option) => option.command === command) ?? null;
}

function slashCommandRemainder(value: string, command: ComposerCommand): string {
  const trimmed = value.trim();
  const prefix = `/${command}`;
  if (!trimmed.toLowerCase().startsWith(prefix)) return "";
  return trimmed.slice(prefix.length).trimStart();
}

export function getSlashQuery(value: string): string | null {
  const trimmed = value.trimStart();
  if (!trimmed.startsWith("/")) return null;
  const token = trimmed.split(/\s/, 1)[0] ?? "";
  if (token.length !== trimmed.length) return null;
  if (token.length <= 1) return "";
  return token.slice(1).toLowerCase();
}

function findMentionTrigger(value: string, caret: number): MentionTrigger | null {
  if (caret < 0) return null;
  const uptoCaret = value.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/.exec(uptoCaret);
  if (!match) return null;
  const full = match[0];
  const query = match[2] ?? "";
  const start = uptoCaret.length - full.length + (match[1]?.length ?? 0);
  return { start, end: caret, query };
}

function assetSearchQuery(raw: string): string {
  const separator = raw.indexOf(":");
  return separator < 0 ? raw.trim() : raw.slice(separator + 1).trim();
}

function assetKindHint(raw: string): AssetMentionKind | null {
  const separator = raw.indexOf(":");
  if (separator < 0) return null;
  const kind = raw.slice(0, separator).toLowerCase();
  return assetKinds.includes(kind as AssetMentionKind) ? kind as AssetMentionKind : null;
}

interface WorkspaceAssetHit {
  kind: AssetMentionKind;
  name: string;
  path?: string;
  id?: string;
  detail?: string;
}

function toAssetSuggestion(entry: WorkspaceAssetHit): MentionSuggestion {
  return {
    id: `${entry.kind}:${entry.path}`,
    name: entry.name,
    kind: entry.kind,
    path: entry.path,
    detail: entry.path,
  };
}

const CACHED_LIST_TTL_MS = 60_000;
let cachedRootFolders: { at: number; items: MentionSuggestion[] } | null = null;
const namedAssetKinds: NamedAssetKind[] = ["workflow", "mcp", "skill", "task", "culture"];
const assetDisplay = {
  file: [FileIcon, "Files"],
  folder: [Folder, "Folders"],
  mcp: [ArrowRight, "Connectors"],
  skill: [Zap, "Skills"],
  task: [ListTodo, "Tasks"],
  culture: [BookOpen, "Culture"],
  workflow: [Workflow, "Workflows"],
} satisfies Record<AssetMentionKind, readonly [typeof FileIcon, string]>;
let cachedNamedAssets: { at: number; items: MentionSuggestion[] } | null = null;

function isNamedAssetKind(kind: AssetMentionKind | null): kind is NamedAssetKind {
  return kind !== null && kind !== "file" && kind !== "folder";
}

interface AtomicTokenRange {
  start: number;
  end: number;
}

type ComposerPart =
  | { type: "text"; start: number; end: number; text: string }
  | {
      type: "asset";
      start: number;
      end: number;
      raw: string;
      trailingSpace: boolean;
      kind: AssetMentionKind;
      label: string;
    }
  | {
      type: "mention";
      start: number;
      end: number;
      raw: string;
      trailingSpace: boolean;
      name: string;
    };

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ASSET_ICON_PATHS: Record<AssetMentionKind, string> = {
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  mcp: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  skill: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  task: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  culture: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  workflow: '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>',
};

function assetIconSvg(kind: AssetMentionKind): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-mute">${ASSET_ICON_PATHS[kind]}</svg>`;
}

function renderPartsToHtml(parts: ComposerPart[]): string {
  return parts
    .map((part) => {
      if (part.type === "text") return escapeHtml(part.text);
      const margin = part.trailingSpace ? " margin-right:0.25rem;" : "";
      const inner = part.type === "asset" ? `${assetIconSvg(part.kind)}<span>${escapeHtml(part.label)}</span>` : `@${escapeHtml(part.name)}`;
      return `<span contenteditable="false" data-composer-token data-raw="${escapeHtml(part.raw)}" data-start="${part.start}" data-end="${part.end}" class="inline-flex h-6 items-center gap-1 rounded-full bg-fill px-2 align-middle text-small font-bold leading-none" style="user-select:all;${margin}">${inner}</span>\u200B`;
    })
    .join("");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function memberMentionNames(suggestions: MentionSuggestion[]): string[] {
  return [...new Set(["all", ...suggestions
    .filter((item) => !item.kind || item.kind === "member")
    .map((item) => item.name)
    .filter(Boolean)])].sort((a, b) => b.length - a.length);
}

function memberMentionPattern(suggestions: MentionSuggestion[]): RegExp {
  const names = memberMentionNames(suggestions);
  return new RegExp(`(^|[^@\\w])@(${names.map(escapeRegex).join("|")})(?=\\s|[^\\w]|$)`, "g");
}

function composerParts(value: string, suggestions: MentionSuggestion[]): ComposerPart[] {
  const tokens: Extract<ComposerPart, { type: "asset" | "mention" }>[] = [];
  let match: RegExpExecArray | null;

  ASSET_REF_PATTERN.lastIndex = 0;
  while ((match = ASSET_REF_PATTERN.exec(value))) {
    const kind = match[1] as AssetMentionKind | undefined;
    const encodedPath = match[2];
    if (!kind || !encodedPath) continue;
    const rawEnd = match.index + match[0].length;
    const trailingSpace = value[rawEnd] === " ";
    const path = decodeAssetReference(encodedPath);
    tokens.push({
      type: "asset",
      start: match.index,
      end: rawEnd + (trailingSpace ? 1 : 0),
      raw: value.slice(match.index, rawEnd + (trailingSpace ? 1 : 0)),
      trailingSpace,
      kind,
      label: path.split("/").pop() || path,
    });
  }

  const mentionPattern = memberMentionPattern(suggestions);
  while ((match = mentionPattern.exec(value))) {
    const prefix = match[1] ?? "";
    const name = match[2] ?? "";
    const start = match.index + prefix.length;
    const rawEnd = start + name.length + 1;
    const trailingSpace = value[rawEnd] === " ";
    tokens.push({
      type: "mention",
      start,
      end: rawEnd + (trailingSpace ? 1 : 0),
      raw: value.slice(start, rawEnd + (trailingSpace ? 1 : 0)),
      trailingSpace,
      name,
    });
  }

  tokens.sort((a, b) => a.start - b.start);
  const parts: ComposerPart[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) continue;
    if (token.start > cursor) {
      parts.push({ type: "text", start: cursor, end: token.start, text: value.slice(cursor, token.start) });
    }
    parts.push(token);
    cursor = token.end;
  }
  if (cursor < value.length) {
    parts.push({ type: "text", start: cursor, end: value.length, text: value.slice(cursor) });
  }
  return parts;
}

function atomicDeleteRange(
  value: string,
  start: number,
  end: number,
  key: string,
  suggestions: MentionSuggestion[],
): AtomicTokenRange | null {
  if (key !== "Backspace" && key !== "Delete" && key !== "Clear") return null;
  const ranges = composerParts(value, suggestions).filter((part) => part.type !== "text");
  if (start !== end) {
    const touched = ranges.filter((range) => start < range.end && end > range.start);
    if (!touched.length) return null;
    return {
      start: Math.min(start, ...touched.map((range) => range.start)),
      end: Math.max(end, ...touched.map((range) => range.end)),
    };
  }

  if (key === "Backspace") {
    return ranges.find((range) => start > range.start && start <= range.end) ?? null;
  }
  if (key === "Delete" || key === "Clear") {
    return ranges.find((range) => start >= range.start && start < range.end) ?? null;
  }
  return null;
}

function rawLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\u200B/g, "").length;
  if (!(node instanceof HTMLElement)) return 0;
  if (node.dataset.raw !== undefined) return node.dataset.raw.length;
  return Array.from(node.childNodes).reduce((sum, child) => sum + rawLength(child), 0);
}

function rawBefore(editor: HTMLElement, node: Node): number {
  let total = 0;
  let current: Node | null = node;
  while (current && current !== editor) {
    let sibling = current.previousSibling;
    while (sibling) {
      total += rawLength(sibling);
      sibling = sibling.previousSibling;
    }
    current = current.parentNode;
  }
  return total;
}

function rawOffset(editor: HTMLElement, container: Node, offset: number): number {
  if (container.nodeType === Node.TEXT_NODE) {
    const textUpToOffset = (container.textContent ?? "").slice(0, offset).replace(/\u200B/g, "");
    return rawBefore(editor, container) + textUpToOffset.length;
  }
  if (container instanceof HTMLElement && container.dataset.raw !== undefined) {
    return rawBefore(editor, container) + (offset > 0 ? container.dataset.raw.length : 0);
  }
  return rawBefore(editor, container) + Array.from(container.childNodes)
    .slice(0, offset)
    .reduce((sum, child) => sum + rawLength(child), 0);
}

function editorSelection(editor: HTMLElement): { start: number; end: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  return {
    start: rawOffset(editor, range.startContainer, range.startOffset),
    end: rawOffset(editor, range.endContainer, range.endOffset),
  };
}

function boundaryForOffset(parent: Node, offset: number): { node: Node; offset: number } {
  let remaining = offset;
  const children = Array.from(parent.childNodes);
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    const length = rawLength(child);
    if (remaining <= length) {
      if (child.nodeType === Node.TEXT_NODE) return { node: child, offset: remaining };
      if (child instanceof HTMLElement && child.dataset.raw !== undefined) {
        return { node: parent, offset: remaining <= 0 ? index : index + 1 };
      }
      return boundaryForOffset(child, remaining);
    }
    remaining -= length;
  }
  return { node: parent, offset: children.length };
}

function placeEditorCaret(editor: HTMLElement, offset: number) {
  const boundary = boundaryForOffset(editor, Math.max(0, offset));
  const range = document.createRange();
  range.setStart(boundary.node, boundary.offset);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function readEditorRaw(editor: HTMLElement): string {
  return Array.from(editor.childNodes)
    .map((node) => {
      if (node instanceof HTMLElement && node.dataset.raw !== undefined) return node.dataset.raw;
      return node.textContent ?? "";
    })
    .join("")
    .replace(/\u00a0/g, " ")
    .replace(/\u200B/g, "");
}

async function loadWorkspaceAssetSuggestions(searchQuery: string): Promise<MentionSuggestion[]> {
  const url = searchQuery
    ? `/api/workspaces/search?q=${encodeURIComponent(searchQuery)}`
    : "/api/workspaces/search";
  if (!searchQuery) {
    const now = Date.now();
    if (cachedRootFolders && now - cachedRootFolders.at < CACHED_LIST_TTL_MS) {
      return cachedRootFolders.items;
    }
    const results = await clientFetchJson<WorkspaceAssetHit[]>(url, { credentials: "include" }).catch(() => []);
    const items = results.map(toAssetSuggestion);
    cachedRootFolders = { at: now, items };
    return items;
  }
  const results = await clientFetchJson<WorkspaceAssetHit[]>(url, { credentials: "include" }).catch(() => []);
  return results.map(toAssetSuggestion);
}

async function loadNamedAssetSuggestions(): Promise<MentionSuggestion[]> {
  const now = Date.now();
  if (cachedNamedAssets && now - cachedNamedAssets.at < CACHED_LIST_TTL_MS) {
    return cachedNamedAssets.items;
  }
  const results = await clientFetchJson<WorkspaceAssetHit[]>(
    "/api/workspaces/assets",
    { credentials: "include" },
  ).catch(() => []);
  const items = results.map(({ id, name, kind, detail }) => ({
    id: id ?? name, name, kind, detail: detail ?? "",
  }));
  cachedNamedAssets = { at: now, items };
  return items;
}

function ChatInputComponent({
  placeholder = "Message, or type / for commands",
  onSend,
  onCommand,
  prefill,
  dropped,
  sendBlockedReason,
  mentionSuggestions = [],
  replyTo,
  onCancelReply,
  draftKey,
  organizationId,
  goalMode: goalModeProp,
  onGoalModeChange,
  scheduleMode: scheduleModeProp,
  onScheduleModeChange,
  stoppableRunIds,
  onStopRuns,
  readOnly = false,
  reasoning,
}: {
  placeholder?: string;
  organizationId?: string;
  onSend: (content: string, attachmentIds?: string[], metadata?: ConversationMessageMetadata) => Promise<void> | void;
  onCommand: (command: ThreadCommand, rawContent?: string, metadata?: ConversationMessageMetadata) => Promise<void> | void;
  /**
   * Programmatic composer fill (e.g. a suggested prompt). Each new `nonce`
   * replaces the draft with `content` and focuses the editor. With `keepDraft`
   * the text that was in the box stays below it.
   */
  prefill?: ComposerPrefill;
  /** Files dropped on the chat. Each new list is added once. */
  dropped?: globalThis.File[];
  /** When set, sending is disabled and this text explains why (tooltip). */
  sendBlockedReason?: string;
  mentionSuggestions?: MentionSuggestion[];
  replyTo?: ChatMessageData | null;
  onCancelReply?: () => void;
  draftKey?: string;
  goalMode?: boolean;
  onGoalModeChange?: (active: boolean) => void;
  scheduleMode?: boolean;
  onScheduleModeChange?: (active: boolean) => void;
  stoppableRunIds?: string[];
  onStopRuns?: () => Promise<void> | void;
  readOnly?: boolean;
  reasoning?: ReasoningChoice;
}) {
  const members = useWorkspaceStore((state) => state.members);
  const activeRuns = useWorkspaceStore((state) => state.globalActiveRuns);
  const faceState = useFaceState();
  const goalMode = goalModeProp ?? false;
  const scheduleMode = scheduleModeProp ?? false;
  const [content, setContent] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isCommanding, setIsCommanding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeMentionIndex, setActiveMentionIndex] = useState(0);
  const router = useRouter();
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);
  /** The text for which the person closed the menu of commands or mentions. It opens again when they type on. */
  const [menuClosedFor, setMenuClosedFor] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [clearConfirmation, setClearConfirmation] = useState(false);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const isHydrated = useIsHydrated();
  const [draftRestored, setDraftRestored] = useState(false);
  if (isHydrated && !draftRestored) {
    const draft = readComposerDraft(draftKey);
    setDraftRestored(true);
    setContent(draft.content);
    setAttachments(draft.attachments);
  }
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef(content);
  const attachmentsRef = useRef<UploadedAttachment[]>([]);
  const uploadControllersRef = useRef(new Map<string, AbortController>());
  const mountedRef = useRef(true);
  const activePlaceholder = scheduleMode
    ? "Describe what to schedule…"
    : goalMode
      ? "Describe the goal…"
      : placeholder;
  const composerPlaceholder = readOnly ? "You can only read this conversation" : activePlaceholder;

  const [appliedPrefillNonce, setAppliedPrefillNonce] = useState(prefill?.nonce);
  if (prefill && prefill.nonce !== appliedPrefillNonce) {
    setAppliedPrefillNonce(prefill.nonce);
    const draft = prefill.keepDraft && !content.includes(prefill.content) ? content.trim() : "";
    setContent(draft ? `${prefill.content}\n\n${draft}` : prefill.content);
    if (prefill.attachments) {
      const added = new Set(attachments.map((attachment) => attachment.id));
      setAttachments([
        ...attachments,
        ...prefill.attachments
          .filter((attachment) => !added.has(attachment.id))
          .map((attachment) => ({
            ...attachment,
            previewUrl: attachment.category === "image" ? thumbnailUrl(attachment.id) : undefined,
          })),
      ]);
    }
    setSelection({ start: prefill.content.length, end: prefill.content.length });
  }

  const getDraft = useCallback(() => contentRef.current, []);
  const voice = useComposerVoiceInput({
    enabled: !readOnly && !uploading,
    getDraft,
    onTranscript: setContent,
    onError: (message) => setError(message),
  });
  const stopVoiceListening = voice.stopListening;

  const focusEditorAt = useCallback((offset: number) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    placeEditorCaret(editor, offset);
  }, []);

  const updateSelectionFromEditor = useCallback(() => {
    const editor = editorRef.current;
    const next = editor ? editorSelection(editor) : null;
    if (next) setSelection(next);
  }, []);

  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  const lastRenderedHtmlRef = useRef("");
  const pendingCaretRef = useRef<number | null>(null);

  // DOM-sync effect: rebuild innerHTML only when token structure changes
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    const parts = composerParts(content, mentionSuggestions);
    const nextHtml = renderPartsToHtml(parts);

    // Only rebuild the DOM when the rendered HTML actually differs.
    // During normal typing the browser handles its own text nodes;
    // we only intervene for programmatic updates (inserts, deletes, pastes).
    if (nextHtml !== lastRenderedHtmlRef.current) {
      lastRenderedHtmlRef.current = nextHtml;
      editor.innerHTML = nextHtml;

      const caret = pendingCaretRef.current ?? content.length;
      pendingCaretRef.current = null;
      requestAnimationFrame(() => {
        editor.focus();
        placeEditorCaret(editor, caret);
      });
    } else if (pendingCaretRef.current !== null) {
      // HTML didn't change but a programmatic action needs the caret placed
      const caret = pendingCaretRef.current;
      pendingCaretRef.current = null;
      requestAnimationFrame(() => {
        editor.focus();
        placeEditorCaret(editor, caret);
      });
    }
  }, [content, mentionSuggestions]);

  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  useEffect(() => {
    if (readOnly || uploading) stopVoiceListening();
  }, [readOnly, uploading, stopVoiceListening]);

  const revokePreviewUrl = useCallback((attachment: UploadedAttachment) => {
    if (attachment.previewUrl?.startsWith("blob:")) {
      URL.revokeObjectURL(attachment.previewUrl);
    }
  }, []);

  useEffect(() => {
    if (prefill && !readOnly) {
      requestAnimationFrame(() => focusEditorAt(prefill.content.length));
    }
    // Focus only when a new prefill arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.nonce]);

  useEffect(() => {
    if (replyTo && !readOnly) {
      requestAnimationFrame(() => focusEditorAt(contentRef.current.length));
    }
  }, [focusEditorAt, readOnly, replyTo]);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(() => {
    if (!draftKey || !draftRestored) return;
    const persistedAttachments = attachments
      .filter((attachment) => !attachment.uploading)
      .map((attachment) => {
        const persisted = { ...attachment };
        delete persisted.previewUrl;
        return persisted;
      });
    if (!content.trim() && persistedAttachments.length === 0) {
      window.sessionStorage.removeItem(`${COMPOSER_DRAFT_PREFIX}${draftKey}`);
      return;
    }
    window.sessionStorage.setItem(`${COMPOSER_DRAFT_PREFIX}${draftKey}`, JSON.stringify({ content, attachments: persistedAttachments }));
  }, [attachments, content, draftKey, draftRestored]);
  const cleanupUploads = useCallback(() => {
    mountedRef.current = false;
    for (const controller of uploadControllersRef.current.values()) controller.abort();
    uploadControllersRef.current.clear();
    for (const attachment of attachmentsRef.current) revokePreviewUrl(attachment);
  }, [revokePreviewUrl]);
  useEffect(() => {
    // React can run the cleanup and keep the component, for example after a code change.
    mountedRef.current = true;
    return cleanupUploads;
  }, [cleanupUploads]);
  const hasAttachments = attachments.length > 0;
  const visibleAttachments = readOnly ? [] : attachments;
  const hasDraft = !readOnly && (content.trim().length > 0 || visibleAttachments.length > 0);
  const exactSlashCommand = readOnly || hasAttachments ? null : getExactSlashCommandDefinition(content);
  const slashQuery = readOnly || hasAttachments ? null : getSlashQuery(content);
  const slashMenuOptions = useMemo(
    () => SLASH_COMMANDS.filter((option) => option.command.startsWith(slashQuery ?? "")),
    [slashQuery],
  );
  const slashMenuOpen = slashQuery !== null && menuClosedFor !== content && slashMenuOptions.length > 0;

  const [prevSlashQuery, setPrevSlashQuery] = useState<string | null>(slashQuery);
  if (menuClosedFor !== null && menuClosedFor !== content) setMenuClosedFor(null);
  if (slashQuery !== prevSlashQuery) {
    setPrevSlashQuery(slashQuery);
    setActiveSlashIndex(0);
  }

  const working = isSending || isCommanding || uploading;
  const canStopRun = Boolean(stoppableRunIds?.length && onStopRuns);
  const stoppableAgents = new Set(
    stoppableRunIds?.map((runId) => {
      const agentId = activeRuns.find((run) => run.id === runId)?.agentId;
      return members.find((member) => member.id === agentId)?.name;
    }),
  );
  const onlyAgent = stoppableAgents.size === 1 ? [...stoppableAgents][0] : undefined;
  const stopRunLabel = onlyAgent ? `Stop ${onlyAgent}` : (stoppableRunIds?.length ?? 0) > 1 ? "Stop all" : "Stop";
  const canSend =
    !readOnly &&
    (content.trim().length > 0 || visibleAttachments.length > 0 || Boolean(exactSlashCommand));
  // With nothing to send, Stop takes the place of Send, and Enter stops the run.
  const showStopInsteadOfSend = canStopRun && !hasDraft && !working && !voice.isListening;
  const blockedReason = exactSlashCommand ? undefined : sendBlockedReason;
  const mentionTrigger = findMentionTrigger(content, selection.start);
  const mentionQuery = mentionTrigger?.query ?? "";
  const mentionSearchQuery = assetSearchQuery(mentionQuery);
  const mentionAssetKind = assetKindHint(mentionQuery);
  const mentionOpen = mentionTrigger !== null;
  const shouldFetchAssetSuggestions =
    !readOnly && mentionOpen && !(mentionAssetKind === "file" && !mentionSearchQuery);
  const [assetSuggestions, setAssetSuggestions] = useState<MentionSuggestion[]>([]);
  const [namedAssetSuggestions, setNamedAssetSuggestions] = useState<
    Record<NamedAssetKind, MentionSuggestion[]>
  >({ workflow: [], mcp: [], skill: [], task: [], culture: [] });

  const [prevMentionQuery, setPrevMentionQuery] = useState(mentionQuery);
  if (mentionQuery !== prevMentionQuery) {
    setPrevMentionQuery(mentionQuery);
    setActiveMentionIndex(0);
  }

  const [prevShouldFetchAssetSuggestions, setPrevShouldFetchAssetSuggestions] = useState(
    shouldFetchAssetSuggestions,
  );
  if (shouldFetchAssetSuggestions !== prevShouldFetchAssetSuggestions) {
    setPrevShouldFetchAssetSuggestions(shouldFetchAssetSuggestions);
    if (!shouldFetchAssetSuggestions) {
      setAssetSuggestions([]);
    }
  }

  useEffect(() => {
    if (!shouldFetchAssetSuggestions) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!mentionAssetKind || mentionAssetKind === "file" || mentionAssetKind === "folder") {
        void loadWorkspaceAssetSuggestions(mentionSearchQuery).then((items) => {
          if (!cancelled) setAssetSuggestions(items);
        });
      }
      if (!mentionAssetKind || isNamedAssetKind(mentionAssetKind)) {
        void loadNamedAssetSuggestions().then((items) => {
          if (!cancelled) {
            setNamedAssetSuggestions(Object.fromEntries(
              namedAssetKinds.map((kind) => [kind, items.filter((item) => item.kind === kind)]),
            ) as Record<NamedAssetKind, MentionSuggestion[]>);
          }
        });
      }
    }, mentionSearchQuery ? 200 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionAssetKind, mentionSearchQuery, shouldFetchAssetSuggestions]);

  const mentionMenuSections = useMemo(() => {
    if (!mentionTrigger) return [];
    const searchQuery = mentionSearchQuery.toLowerCase();
    const matches = (suggestion: MentionSuggestion) =>
      !searchQuery ||
      suggestion.name.toLowerCase().includes(searchQuery) ||
      (suggestion.detail ?? "").toLowerCase().includes(searchQuery);
    const visible = (kind: AssetMentionKind) => !mentionAssetKind || mentionAssetKind === kind;
    return [
      {
        label: "Members",
        items: !mentionAssetKind
          ? mentionSuggestions.filter((item) => (!item.kind || item.kind === "member") && matches(item))
          : [],
      },
      ...namedAssetKinds.map((kind) => ({
        label: assetDisplay[kind][1],
        items: visible(kind) ? namedAssetSuggestions[kind].filter(matches) : [],
      })),
      ...(["folder", "file"] as const).map((kind) => ({
        label: assetDisplay[kind][1],
        items: visible(kind) ? assetSuggestions.filter((item) => item.kind === kind) : [],
      })),
    ].filter((section) => section.items.length);
  }, [assetSuggestions, mentionAssetKind, mentionSearchQuery, mentionSuggestions, mentionTrigger, namedAssetSuggestions]);

  const flatSuggestions = useMemo(() => {
    const items: MentionSuggestion[] = [];
    for (const section of mentionMenuSections) {
      items.push(...section.items);
    }
    return items;
  }, [mentionMenuSections]);

  const mentionSectionOffsets = useMemo(() => {
    const offsets: number[] = [];
    let next = 0;
    for (const section of mentionMenuSections) {
      offsets.push(next);
      next += section.items.length;
    }
    return offsets;
  }, [mentionMenuSections]);
  const mentionMenuOpen = mentionOpen && menuClosedFor !== content && flatSuggestions.length > 0;
  const menuOpen = slashMenuOpen || mentionMenuOpen;
  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setMenuClosedFor(content);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [content, menuOpen]);
  const activeReplyTo = readOnly ? null : replyTo;
  const activeSlashSelection = Math.min(activeSlashIndex, Math.max(slashMenuOptions.length - 1, 0));

  const thumbnailUrl = (attachmentId: string) =>
    `/api/attachments/${encodeURIComponent(attachmentId)}/thumbnail?organizationId=${encodeURIComponent(organizationId ?? "")}`;

  const updateAttachment = (attachmentId: string, updater: (attachment: UploadedAttachment) => UploadedAttachment) => {
    setAttachments((current) => current.map((attachment) => (attachment.id === attachmentId ? updater(attachment) : attachment)));
  };

  const cancelAttachmentUpload = (attachmentId: string) => {
    uploadControllersRef.current.get(attachmentId)?.abort();
    uploadControllersRef.current.delete(attachmentId);
  };

  const removeAttachment = (attachmentId: string) => {
    cancelAttachmentUpload(attachmentId);
    setAttachments((current) => {
      const attachment = current.find((item) => item.id === attachmentId);
      if (attachment) revokePreviewUrl(attachment);
      return current.filter((item) => item.id !== attachmentId);
    });
  };

  const uploadOne = async (file: globalThis.File, organizationIdValue: string): Promise<void> => {
    const tempId = crypto.randomUUID();
    const controller = new AbortController();
    uploadControllersRef.current.set(tempId, controller);
    const previewUrl = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
    const tempAttachment: UploadedAttachment = {
      id: tempId,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      category: categorizeAttachment(file.type),
      sizeBytes: file.size,
      previewUrl,
      uploading: true,
    };
    setAttachments((current) => [...current, tempAttachment]);

    try {
      const form = new FormData();
      form.set("organizationId", organizationIdValue);
      form.set("file", file);
      const body = await clientFetchJson<unknown>("/api/attachments", {
        method: "POST",
        signal: controller.signal,
        body: form,
      }, "Unable to upload attachment.");
      const parsed = AttachmentSchema.safeParse(body);
      if (!parsed.success) {
        throw new Error("Unexpected attachment response.");
      }
      const attachment = parsed.data;
      if (!mountedRef.current) return;
      updateAttachment(tempId, (current) => {
        if (current.previewUrl?.startsWith("blob:")) {
          URL.revokeObjectURL(current.previewUrl);
        }
        return {
          id: attachment.id,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          category: attachment.category,
          sizeBytes: attachment.sizeBytes,
          previewUrl:
            attachment.category === "image" ? thumbnailUrl(attachment.id) : undefined,
          uploading: false,
        };
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      if (!mountedRef.current) return;
      revokePreviewUrl(tempAttachment);
      removeAttachment(tempId);
      throw err;
    } finally {
      uploadControllersRef.current.delete(tempId);
    }
  };

  const uploadFiles = async (files: globalThis.File[]) => {
    if (!organizationId) {
      setError("Missing organization context for attachments.");
      return;
    }
    if (files.length === 0) return;

    setError(null);
    voice.stopListening();
    setUploading(true);
    setUploadProgress(0);
    let processed = 0;

    try {
      for (const file of files) {
        try {
          await uploadOne(file, organizationId);
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            break;
          }
          setError(err instanceof Error ? err.message : "Unable to upload attachment.");
          break;
        } finally {
          processed += 1;
          setUploadProgress(Math.round((processed / files.length) * 100));
        }
      }
    } finally {
      setUploading(false);
    }
  };

  const handleFiles = (files: globalThis.File[]) => {
    if (readOnly || uploading) return;
    void uploadFiles(files);
  };

  useEffect(() => {
    if (dropped?.length) queueMicrotask(() => handleFiles(dropped));
    // Add each drop once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropped]);

  const handleAttachmentInput = (event: ChangeEvent<HTMLInputElement>) => {
    if (readOnly) {
      event.currentTarget.value = "";
      return;
    }
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    handleFiles(files);
  };

  function categorizeAttachment(mimeType: string): AttachmentCategory {
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType.startsWith("video/")) return "video";
    if (
      mimeType.startsWith("text/") ||
      mimeType === "application/pdf" ||
      mimeType === "application/json" ||
      mimeType === "application/xml"
    ) {
      return "document";
    }
    if (
      mimeType === "application/zip" ||
      mimeType === "application/gzip" ||
      mimeType === "application/x-7z-compressed"
    ) {
      return "archive";
    }
    return "other";
  }

  function formatAttachmentSize(sizeBytes: number): string {
    if (sizeBytes < 1024) return `${sizeBytes} B`;
    if (sizeBytes < 1024 * 1024) return `${Math.round(sizeBytes / 102.4) / 10} KB`;
    return `${Math.round(sizeBytes / 104857.6) / 10} MB`;
  }

  function getAttachmentIcon(category: AttachmentCategory) {
    if (category === "image") return FileImage;
    if (category === "document") return FileText;
    if (category === "audio") return FileAudio;
    if (category === "video") return FileVideo;
    if (category === "archive") return FileArchive;
    return FileIcon;
  }

  const insertMention = (suggestion: MentionSuggestion) => {
    if (!mentionTrigger) return;
    const before = content.slice(0, mentionTrigger.start);
    const after = content.slice(mentionTrigger.end);
    const isAsset = suggestion.kind && suggestion.kind !== "member";
    const value = suggestion.kind === "file" || suggestion.kind === "folder"
      ? suggestion.path ?? suggestion.name
      : suggestion.name;
    const mentionValue = isAsset
      ? `@${suggestion.kind}:${encodeURIComponent(value)} `
      : `@${suggestion.name} `;
    const next = `${before}${mentionValue}${after}`;
    const nextCaret = before.length + mentionValue.length;
    pendingCaretRef.current = nextCaret;
    setContent(next);
    setSelection({ start: nextCaret, end: nextCaret });
    setActiveMentionIndex(0);
  };

  const clearDraft = () => {
    // The composer is gone, and cannot clear its draft, if the person switched
    // conversation before the daemon answered.
    if (draftKey) window.sessionStorage.removeItem(`${COMPOSER_DRAFT_PREFIX}${draftKey}`);
    setContent("");
    setSelection({ start: 0, end: 0 });
    setAttachments([]);
    setUploadProgress(0);
  };

  const send = async () => {
    const next = content.trim();
    if (sendBlockedReason) return;
    if (isSending || uploading || (next.length === 0 && attachments.length === 0)) return;

    if (attachments.length === 0 && LOOKS_LIKE_COMMAND.test(next)) {
      setError(`There is no command ${next}. Type / to see all commands.`);
      return;
    }
    voice.stopListening();
    setError(null);
    setIsSending(true);
    try {
      await onSend(next, attachments.map((attachment) => attachment.id), {
        ...(goalMode ? { goalMode: true } : {}),
        ...(scheduleMode ? { scheduleMode: true } : {}),
        reasoningEffort: reasoning?.chosen,
      });
      for (const attachment of attachments) {
        revokePreviewUrl(attachment);
      }
      clearDraft();
      if (scheduleMode) onScheduleModeChange?.(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to send message.");
    } finally {
      setIsSending(false);
    }
  };

  const runSlashCommand = async (command: SlashMenuOption) => {
    if (isSending || isCommanding || uploading) return;
    if (command.command === "goal" || command.command === "schedule") {
      const remainder = slashCommandRemainder(content, command.command);
      if (command.command === "goal") onGoalModeChange?.(!goalMode);
      else onScheduleModeChange?.(true);
      setError(null);
      pendingCaretRef.current = remainder.length;
      setContent(remainder);
      setSelection({ start: remainder.length, end: remainder.length });
      setClearConfirmation(false);
      requestAnimationFrame(() => focusEditorAt(remainder.length));
      return;
    }
    // The command stays in the box until it is done, which can take a while. The menu must not.
    setMenuClosedFor(content);
    if (command.command === "usage") {
      clearDraft();
      router.push(settingsHref("token-usage"));
      return;
    }
    if (command.command === "clear") {
      setClearConfirmation(true);
      setError(null);
      return;
    }

    setError(null);
    setIsCommanding(true);
    voice.stopListening();
    try {
      const currentContent = content;
      await onCommand(command.command, currentContent, {
        ...(goalMode ? { goalMode: true } : {}),
        ...(scheduleMode ? { scheduleMode: true } : {}),
        reasoningEffort: reasoning?.chosen,
      });
      clearDraft();
      setClearConfirmation(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to run command.");
    } finally {
      setIsCommanding(false);
    }
  };

  const confirmClear = async () => {
    setIsCommanding(true);
    voice.stopListening();
    try {
      const currentContent = content;
      await onCommand("clear", currentContent);
      clearDraft();
      setClearConfirmation(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to run clear command.");
    } finally {
      setIsCommanding(false);
    }
  };

  const submitComposer = async () => {
    if (showStopInsteadOfSend) {
      await stopRun();
      return;
    }
    if (exactSlashCommand) {
      await runSlashCommand(exactSlashCommand);
      return;
    }
    await send();
  };

  const stopRun = async () => {
    if (!stoppableRunIds?.length || !onStopRuns || isStopping) return;
    setError(null);
    setIsStopping(true);
    try {
      await onStopRuns();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to stop the run.");
    } finally {
      setIsStopping(false);
    }
  };

  const menuClass = "absolute bottom-full left-0 z-20 mb-2.5 max-h-80 w-full overflow-y-auto rounded-group border border-line bg-card p-1.5 text-ink shadow-xl";
  const rowClass = (active: boolean) =>
    `flex h-8.5 w-full items-center gap-2.5 rounded-field px-2.5 text-left max-md:h-10 ${active ? "bg-tint-strong" : "hover:bg-fill"}`;
  const modeChip = (label: string, Icon: typeof Flag, offLabel: string, onOff?: () => void) => (
    <span className="inline-flex h-8.5 items-center gap-2 rounded-full bg-tint-strong pr-1 pl-3 text-sub font-bold text-accent-ink">
      <Icon className="size-4" aria-hidden="true" />
      {label}
      <IconButton label={offLabel} size="sm" className="!size-7 !text-accent-ink" disabled={readOnly} onClick={onOff}>
        <X />
      </IconButton>
    </span>
  );

  return (
    <div className="shrink-0 px-3 pt-1.5">
      <div
        ref={rootRef}
        className="relative"
      >
        <ConfirmDialog
          isOpen={clearConfirmation}
          onClose={() => { if (!isCommanding) { setClearConfirmation(false); setError(null); } }}
          title="Clear conversation"
          message="Older messages are summarized into one archive note and hidden from the thread. This can't be undone."
          errorMessage={clearConfirmation ? error ?? undefined : undefined}
          confirmLabel="Clear"
          busy={isCommanding}
          onConfirm={confirmClear}
        />
        <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleAttachmentInput} />

        {slashMenuOpen ? (
          <div role="group" aria-label="Commands" className={`${menuClass} max-w-105`}>
            <p className="px-2.5 pt-1 pb-0.5 text-label text-faint">Commands</p>
            {slashMenuOptions.map((option, index) => (
              <button
                key={option.command}
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  void runSlashCommand(option);
                }}
                onMouseEnter={() => setActiveSlashIndex(index)}
                className={rowClass(index === activeSlashSelection)}
              >
                <option.Icon className="size-4 shrink-0 text-mute" aria-hidden="true" />
                <strong className="shrink-0">/{option.command}</strong>
                <span className="min-w-0 truncate text-small text-mute">{option.description}</span>
              </button>
            ))}
          </div>
        ) : null}
        {!readOnly && mentionMenuOpen ? (
          <div role="group" aria-label="Mentions" className={`${menuClass} max-w-80`}>
            {mentionMenuSections.map((section, sectionIndex) => (
              <div key={section.label}>
                {mentionMenuSections.length > 1 ? <p className="px-2.5 pt-1 pb-0.5 text-label text-faint">{section.label}</p> : null}
                {section.items.map((suggestion, itemIndex) => {
                  const index = (mentionSectionOffsets[sectionIndex] ?? 0) + itemIndex;
                  const member = members.find((item) => item.id === suggestion.id);
                  const Icon = suggestion.kind && suggestion.kind !== "member" ? assetDisplay[suggestion.kind][0] : null;
                  const detail =
                    suggestion.kind === "file" || suggestion.kind === "folder"
                      ? suggestion.path
                      : Icon
                        ? suggestion.detail
                        : suggestion.detail && roleTitle(suggestion.detail, []);
                  return (
                    <button
                      key={suggestion.id}
                      type="button"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        insertMention(suggestion);
                      }}
                      onMouseEnter={() => setActiveMentionIndex(index)}
                      className={rowClass(index === activeMentionIndex)}
                    >
                      {Icon ? (
                        <Icon className="size-4 shrink-0 text-mute" aria-hidden="true" />
                      ) : member ? (
                        <MemberFace member={member} members={members} state={faceState(member.id)} size={22} />
                      ) : null}
                      <strong className="max-w-2/3 shrink-0 truncate">{suggestion.name}</strong>
                      {detail ? <span className="min-w-0 truncate text-small text-mute">{detail}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}

        <div
          className="rounded-bubble border border-line bg-card p-1.5 shadow-card focus-within:border-accent"
        >
          {activeReplyTo && (
            <div className="flex items-center gap-2 px-3 pt-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-small font-bold text-accent-ink">Replying to {activeReplyTo.name}</p>
                <MarkdownInline content={activeReplyTo.content} className="block truncate text-small text-mute" />
              </div>
              {onCancelReply && (
                <IconButton label="Cancel reply" size="sm" onClick={onCancelReply}>
                  <X />
                </IconButton>
              )}
            </div>
          )}
          {goalMode || scheduleMode ? (
            <div className="flex flex-wrap gap-2 px-2.5 pt-2">
              {goalMode ? modeChip("Goal", Flag, "Disable goal mode", () => onGoalModeChange?.(false)) : null}
              {scheduleMode ? modeChip("Schedule", Clock, "Disable schedule mode", () => onScheduleModeChange?.(false)) : null}
            </div>
          ) : null}
          {visibleAttachments.length > 0 ? (
            <div className="px-2 pt-2">
              <div className="flex gap-2 overflow-x-auto pb-1">
                {visibleAttachments.map((attachment) => {
                  const Icon = getAttachmentIcon(attachment.category);
                  return (
                    <div
                      key={attachment.id}
                      className={`relative shrink-0 overflow-hidden rounded-field border border-line ${
                        attachment.category === "image" ? "size-24" : "w-56"
                      } ${attachment.uploading ? "opacity-80" : ""}`}
                    >
                      {attachment.category === "image" ? (
                        // eslint-disable-next-line @next/next/no-img-element -- blob or cookie-backed API URL
                        <img
                          src={attachment.previewUrl ?? thumbnailUrl(attachment.id)}
                          alt={attachment.filename}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full items-center gap-3 py-2 pr-9 pl-3">
                          <Icon className="size-6 shrink-0 text-mute" aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-small font-bold">{attachment.filename}</p>
                            <p className="text-label text-mute">{formatAttachmentSize(attachment.sizeBytes)}</p>
                          </div>
                        </div>
                      )}
                      {attachment.uploading ? (
                        <div className="absolute inset-0 flex items-center justify-center">
                          <Loader2 className="size-5 motion-safe:animate-spin" aria-hidden="true" />
                        </div>
                      ) : null}
                      <IconButton
                        label={`Remove ${attachment.filename}`}
                        size="sm"
                        kind="soft"
                        onClick={() => removeAttachment(attachment.id)}
                        className="!absolute top-1 right-1 !size-7"
                      >
                        <X />
                      </IconButton>
                    </div>
                  );
                })}
              </div>
              {uploading ? (
                <div role="status" className="mt-1.5">
                  <p className="mb-1 text-small text-mute">Uploading attachments…</p>
                  <div className="h-1 overflow-hidden rounded-full bg-fill">
                    <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${uploadProgress}%` }} />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="relative min-w-0 px-3 py-2">
            {!content ? (
              <span className="pointer-events-none absolute inset-x-3 top-2 truncate text-faint">{composerPlaceholder}</span>
            ) : null}
            <div
              ref={editorRef}
              role="textbox"
              aria-label="Message"
              aria-multiline="true"
              contentEditable={!readOnly}
              suppressContentEditableWarning
              className="relative z-10 max-h-18 min-h-6 w-full overflow-y-auto whitespace-pre-wrap break-words leading-6 !outline-none [overflow-wrap:anywhere]"
              onInput={(event) => {
                const editor = event.currentTarget;
                const next = readEditorRaw(editor);
                const nextSelection = editorSelection(editor) ?? { start: next.length, end: next.length };

                // Compute what the rendered HTML *would* be for this new text.
                // If it matches what we last wrote, the browser handled the
                // edit natively and we only need to sync React state — no
                // innerHTML rebuild needed (the DOM-sync useEffect will
                // see matching HTML and skip the write).
                const parts = composerParts(next, mentionSuggestions);
                const html = renderPartsToHtml(parts);
                lastRenderedHtmlRef.current = html;

                setContent(next);
                setSelection(nextSelection);
                setActiveMentionIndex(0);
              }}
              onPaste={(event) => {
                event.preventDefault();
                const liveSelection = editorSelection(event.currentTarget) ?? selection;
                const pasteText = event.clipboardData.getData("text/plain");
                const current = contentRef.current;
                const next = current.slice(0, liveSelection.start) + pasteText + current.slice(liveSelection.end);
                const nextCaret = liveSelection.start + pasteText.length;
                pendingCaretRef.current = nextCaret;
                setContent(next);
                setSelection({ start: nextCaret, end: nextCaret });
                setActiveMentionIndex(0);
              }}
              onSelect={updateSelectionFromEditor}
              onClick={() => {
                updateSelectionFromEditor();
                setActiveMentionIndex(0);
              }}
              onKeyUp={updateSelectionFromEditor}
              onKeyDown={(event) => {
                const liveSelection = editorSelection(event.currentTarget) ?? selection;
                const tokenDelete = atomicDeleteRange(
                  content,
                  liveSelection.start,
                  liveSelection.end,
                  event.key,
                  mentionSuggestions,
                );
                if (tokenDelete) {
                  event.preventDefault();
                  const next = content.slice(0, tokenDelete.start) + content.slice(tokenDelete.end);
                  pendingCaretRef.current = tokenDelete.start;
                  setContent(next);
                  setSelection({ start: tokenDelete.start, end: tokenDelete.start });
                  setActiveMentionIndex(0);
                  return;
                }
                if (exactSlashCommand && event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void runSlashCommand(exactSlashCommand);
                  return;
                }
                if (slashMenuOpen) {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setActiveSlashIndex((index) =>
                      (index + 1) % slashMenuOptions.length,
                    );
                    return;
                  }
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setActiveSlashIndex((index) =>
                      (index - 1 + slashMenuOptions.length) % slashMenuOptions.length,
                    );
                    return;
                  }
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    const selected = slashMenuOptions[activeSlashSelection];
                    if (selected) {
                      void runSlashCommand(selected);
                    }
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setMenuClosedFor(content);
                    return;
                  }
                }
                if (mentionMenuOpen) {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setActiveMentionIndex((index) =>
                      (index + 1) % flatSuggestions.length,
                    );
                    return;
                  }
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setActiveMentionIndex((index) =>
                      (index - 1 + flatSuggestions.length) %
                      flatSuggestions.length,
                    );
                    return;
                  }
                  if (event.key === "Enter" || event.key === "Tab") {
                    event.preventDefault();
                    insertMention(
                      flatSuggestions[activeMentionIndex] ??
                      flatSuggestions[0],
                    );
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setMenuClosedFor(content);
                    return;
                  }
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void submitComposer();
                }
              }}
            />
          </div>
          <div className="flex items-center gap-0.5">
            <IconButton label="Attach a file" onClick={() => fileInputRef.current?.click()} disabled={readOnly || uploading || voice.isListening}>
              <Paperclip />
            </IconButton>
            {onGoalModeChange ? (
              <Button kind="ghost" size="sm" aria-pressed={goalMode} disabled={readOnly} onClick={() => onGoalModeChange(!goalMode)} className="!px-2.5 !text-small !font-normal">
                <Flag aria-hidden="true" />
                Goal
              </Button>
            ) : null}
            {!readOnly && voice.support.supported ? (
              <IconButton
                label={voice.isListening ? "Stop listening" : "Dictate"}
                kind={voice.isListening ? "soft" : "ghost"}
                aria-pressed={voice.isListening}
                disabled={working}
                onClick={voice.toggleListening}
              >
                {voice.isListening ? <Square className="fill-current" /> : <Mic />}
              </IconButton>
            ) : null}
            {voice.isListening ? <VoiceInputWaves levels={voice.audioLevels} /> : null}
            <span className="flex-1" />
            {reasoning ? (
              <Select
                size="sm"
                value={reasoning.value ?? ""}
                onChange={(event) => reasoning.onChange(event.target.value)}
                options={reasoning.options}
                placeholder="Reasoning"
                ariaLabel="Reasoning effort"
                menuPlacement="up"
                className="mr-1 min-w-0 max-w-36 max-sm:hidden [&>button]:border-transparent [&>button]:text-mute"
                menuClassName="w-max"
                disabled={readOnly}
              />
            ) : null}
            {canStopRun ? (
              <Button kind="soft" size="sm" busy={isStopping} onClick={() => void stopRun()} className="!text-small">
                {isStopping ? null : <Square className="!size-2.5 fill-current" aria-hidden="true" />}
                <span className="max-w-32 truncate">{stopRunLabel}</span>
              </Button>
            ) : null}
            {showStopInsteadOfSend ? null : (
              <IconButton
                label={
                  blockedReason ??
                  (exactSlashCommand?.command === "clear"
                    ? "Clear conversation"
                    : exactSlashCommand?.command === "summarize"
                      ? "Run summarize"
                      : exactSlashCommand?.command === "schedule"
                        ? "Enable schedule mode"
                        : exactSlashCommand?.command === "usage"
                          ? "Open token use"
                        : "Send message")
                }
                kind={canSend ? "main" : "soft"}
                disabled={working || !canSend || Boolean(blockedReason)}
                onClick={() => void submitComposer()}
                className="ml-1"
              >
                {working ? <Loader2 className="motion-safe:animate-spin" /> : <ArrowUp />}
              </IconButton>
            )}
          </div>
        </div>
        {error && !clearConfirmation ? (
          <p role="alert" className="mx-3 mt-2 text-small font-semibold text-bad-ink">{withSettingsLinks(error)}</p>
        ) : null}
      </div>
    </div>
  );
}

export const ChatInput = memo(ChatInputComponent);
