import { useCallback, useMemo, useState } from "react";
import { ASSET_REF_PATTERN, decodeAssetReference } from "@ujima/shared";
import { marked } from "marked";

const SAFE_URL_PROTOCOLS = /^(https?:|mailto:)/i;
const HTML_ESCAPE: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function h(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => HTML_ESCAPE[ch]);
}

export function sanitizeUrl(href: unknown): string {
  if (typeof href !== "string") return "";
  if (SAFE_URL_PROTOCOLS.test(href)) return href;
  return "";
}

const EMPTY_MENTION_NAMES: string[] = [];
const MAX_CACHE_SIZE = 50;
function assetIcon(shapes: string): string {
  return `<svg class="inline h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">${shapes}</svg>`;
}
const ASSET_REFERENCE_ICONS: Record<string, string> = {
  folder: assetIcon('<path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/>'),
  file: assetIcon('<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/>'),
  mcp: assetIcon('<path d="M5 12h14M12 5l7 7-7 7"/>'),
  skill: assetIcon('<path d="M13 10V3L4 14h7v7l9-11h-7z"/>'),
  task: assetIcon('<path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 14l2 2 4-4"/>'),
  culture: assetIcon('<path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/>'),
};
const FILE_TOKEN_CLASS =
  "inline-flex items-center gap-1 rounded-[7px] border border-line bg-card px-1.5 align-middle text-label font-semibold text-ink";

function getFromCache<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const val = cache.get(key);
  if (val !== undefined) {
    cache.delete(key);
    cache.set(key, val);
  }
  return val;
}

function setToCache<K, V>(cache: Map<K, V>, key: K, value: V) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_SIZE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rendererCaches = new Map<string, any>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getRenderer(mentionNames: string[]): any {
  const key = mentionNames.join("\u0000");
  let renderer = getFromCache(rendererCaches, key);
  if (!renderer) {
    renderer = createRenderer(mentionNames);
    setToCache(rendererCaches, key, renderer);
  }
  return renderer;
}

function createRenderer(mentionNames: string[]) {
  const renderer = new marked.Renderer();

  renderer.html = function ({ text }: { text: string }) {
    return h(text);
  };

  renderer.code = function ({ text, lang }: { text: string; lang?: string }) {
    const label = lang ? `<span class="block px-4 pt-2 text-label text-faint">${h(lang)}</span>` : "";
    return `<div class="my-2 overflow-hidden rounded-field border border-line bg-card text-ink">${label}<pre class="overflow-x-auto px-4 py-3 font-mono text-label leading-relaxed"><code>${h(text)}</code></pre></div>`;
  };

  renderer.codespan = function ({ text }: { text: string }) {
    return `<code class="rounded-[7px] bg-tint-strong px-1.5 py-0.5 font-mono text-label text-accent-ink">${h(text)}</code>`;
  };

  renderer.blockquote = function ({ tokens }: { tokens: unknown[] }) {
    return `<blockquote class="my-1 border-l-2 border-current/30 pl-3 opacity-80">${this.parser.parse(tokens as never)}</blockquote>`;
  };

  renderer.link = function ({ href, tokens }: { href: string; tokens: unknown[] }) {
    return `<a href="${h(sanitizeUrl(href))}" class="font-semibold text-accent-ink underline underline-offset-2" target="_blank" rel="noopener noreferrer">${this.parser.parseInline(tokens as never)}</a>`;
  };

  renderer.image = function ({ href, title, text }: { href: string; title: string | null; text: string }) {
    const safeUrl = sanitizeUrl(href);
    if (!safeUrl) return "";
    return `<img src="${h(safeUrl)}" alt="${h(text)}" ${title ? `title="${h(title)}"` : ""} class="my-3 inline-block max-w-full rounded-field border border-line" />`;
  };

  renderer.text = function ({ text }: { text: string }) {
    return renderInlineMarkdown(text, mentionNames);
  };

  return renderer;
}

export function highlightFileReferences(text: string): string {
  ASSET_REF_PATTERN.lastIndex = 0;
  return text.replace(ASSET_REF_PATTERN, (_match, kind, encodedPath) => {
    const path = decodeAssetReference(encodedPath);
    const icon = ASSET_REFERENCE_ICONS[kind] ?? '';
    const name = path.split('/').pop() ?? path;
    const reference = `${h(kind)}:${h(path)}`;
    const fileRef = kind === 'file' || kind === 'folder' ? ` data-file-ref="${reference}"` : '';
    return `<span class="${FILE_TOKEN_CLASS} cursor-pointer hover:bg-fill"${fileRef} data-asset-ref="${reference}" title="${h(path)}">${icon}<span>${h(name)}</span></span>`;
  });
}

export function highlightMentions(text: string, mentionNames: string[]): string {
  const uniqueNames = [...new Set(["all", ...mentionNames].filter((name) => name.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (!uniqueNames.length) return h(text);
  const mentionPattern = new RegExp(
    `(^|[^@\\w])@(${uniqueNames.map((name) => escapeRegex(name)).join("|")})(?=\\s|[^\\w]|$)`,
    "g",
  );

  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = mentionPattern.exec(text))) {
    const prefix = match[1] ?? "";
    const name = match[2] ?? "";
    const matchStart = match.index;
    const mentionStart = matchStart + prefix.length;
    const mentionEnd = mentionStart + 1 + name.length;
    result += h(text.slice(cursor, matchStart));
    result += h(prefix);
    result += `<span class="font-bold">@${h(name)}</span>`;
    cursor = mentionEnd;
  }
  result += h(text.slice(cursor));
  return result;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripScriptTags(content: string): string {
  return content
    .replace(/<script\b[^>]*>/gi, "&lt;script&gt;")
    .replace(/<\/script>/gi, "&lt;/script&gt;");
}

export function normalizeCompactionSummaryMarkdown(content: string): string {
  if (!/^#{1,6}\s+Work State\s*$/m.test(content)) return content;
  return content.replace(/^(\s*)-\s+-\s+/gm, "$1- ");
}

export function renderMarkdown(content: string, mentionNames: string[]): string {
  return marked.parse(stripScriptTags(normalizeCompactionSummaryMarkdown(content)), {
    gfm: true,
    breaks: true,
    renderer: getRenderer(mentionNames),
  }) as string;
}

function joinRenderedFragments(prefix: string, trail: string): string {
  const left = prefix.trimEnd();
  const right = trail.trimStart();
  if (!left) return right;
  if (!right) return left;
  return `${left}\n${right}`;
}

function isBlankLine(line: string): boolean {
  return /^\s*$/.test(line);
}

export function findSafeMarkdownBoundary(content: string): number {
  if (!content) return -1;

  const lines = content.split("\n");
  let offset = 0;
  let boundary = -1;
  let fenceCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineLen = line.length;
    if (/^\s*```/.test(line)) fenceCount += 1;
    if (isBlankLine(line) && fenceCount % 2 === 0) {
      const prev = lines[i - 1] ?? "";
      const next = lines[i + 1] ?? "";
      const trimmedPrev = prev.trim();
      const trimmedNext = next.trim();
      const endsWithHazard =
        /^\s*([-*+]|\d+\.)\s/.test(prev) ||
        /^\s*>/.test(prev) ||
        /^\s{4,}\S/.test(prev) ||
        /^\s*[|:\s-]*\|[|:\s-]*$/.test(prev) ||
        /^=+\s*$/.test(prev) ||
        /^-+\s*$/.test(prev);
      const nextIsSetextUnderline = /^=+\s*$/.test(trimmedNext) || /^-+\s*$/.test(trimmedNext);
      if (!endsWithHazard && !nextIsSetextUnderline && trimmedPrev.length > 0) {
        boundary = offset + lineLen + 1;
      }
    }
    offset += lineLen + 1;
  }

  return boundary;
}

/**
 * Renders one message while it is written. Each message needs its own renderer:
 * it keeps the finished blocks, so only the text after them is parsed again.
 */
export function createStreamingMarkdownRenderer() {
  let prefix = "";
  let prefixHtml = "";
  let prefixMentions = "";

  return (content: string, mentionNames: string[]): string => {
    const boundary = Math.max(findSafeMarkdownBoundary(content), 0);
    const nextPrefix = content.slice(0, boundary);
    const nextMentions = mentionNames.join("\u0000");
    if (nextPrefix !== prefix || nextMentions !== prefixMentions) {
      prefix = nextPrefix;
      prefixMentions = nextMentions;
      prefixHtml = prefix ? renderMarkdown(prefix, mentionNames) : "";
    }
    const trail = content.slice(boundary);
    return joinRenderedFragments(prefixHtml, trail ? renderMarkdown(trail, mentionNames) : "");
  };
}

function highlightMentionsInHtmlMix(text: string, mentionNames: string[]): string {
  return text
    .split(/(<[^>]+>)/g)
    .map((part) => (part.startsWith("<") ? part : highlightMentions(part, mentionNames)))
    .join("");
}

function renderInlineMarkdown(text: string, mentionNames: string[]): string {
  const withFileRefs = highlightFileReferences(text);
  const withMentions = highlightMentionsInHtmlMix(withFileRefs, mentionNames);
  return withMentions
    .replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])\*([^*\n]+?)\*(?=[^\w]|$)/g, "$1<em>$2</em>");
}

export function Markdown({
  content,
  mentionNames = EMPTY_MENTION_NAMES,
  className = "",
  onFileRefClick,
}: {
  content: string;
  mentionNames?: string[];
  className?: string;
  onFileRefClick?: (kind: string, path: string) => void;
}) {
  const [render] = useState(createStreamingMarkdownRenderer);
  const html = useMemo(() => render(content, mentionNames), [content, mentionNames, render]);

  const handleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const chip = target.closest('[data-file-ref]') as HTMLElement | null;
    if (chip?.dataset.fileRef && onFileRefClick) {
      const colonPos = chip.dataset.fileRef.indexOf(':');
      if (colonPos > 0) {
        onFileRefClick(
          chip.dataset.fileRef.slice(0, colonPos),
          chip.dataset.fileRef.slice(colonPos + 1),
        );
      }
    }
  }, [onFileRefClick]);

  return (
    <div
      onClick={handleClick}
      className={`min-w-0 break-words text-sm leading-6 [overflow-wrap:anywhere]
        [&_p]:my-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0
        [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-section
        [&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-extrabold
        [&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:text-base [&_h3]:font-extrabold
        [&_h4]:mt-3 [&_h4]:mb-1.5 [&_h4]:font-bold
        [&_h5]:mt-2 [&_h5]:mb-1 [&_h5]:font-bold
        [&_h6]:mt-2 [&_h6]:mb-1 [&_h6]:font-bold [&_h6]:opacity-70
        [&_ul]:my-2 [&_ol]:my-2 [&_ul]:pl-5 [&_ol]:pl-5 [&_ul]:list-disc [&_ol]:list-decimal
        [&_li]:my-0.5 [&_li]:pl-0 [&_li>p]:my-0 [&_li>p]:inline
        [&_li>ul]:mt-1 [&_li>ol]:mt-1
        [&_input[type='checkbox']]:mr-2 [&_input[type='checkbox']]:align-text-bottom
        [&_hr]:my-3 [&_hr]:border-line
        [&_strong]:font-bold [&_em]:italic [&_a]:underline [&_a]:underline-offset-2 [&_code]:break-words
        [&_kbd]:rounded-md [&_kbd]:border [&_kbd]:border-line [&_kbd]:bg-card [&_kbd]:px-1.5 [&_kbd]:text-label [&_kbd]:font-semibold
        [&_table]:my-3 [&_table]:w-full [&_table]:border-separate [&_table]:border-spacing-0 [&_table]:overflow-hidden
        [&_table]:rounded-field [&_table]:border [&_table]:border-line [&_table]:bg-card [&_table]:text-left
        [&_table]:text-small [&_table]:text-ink max-sm:[&_table]:block max-sm:[&_table]:overflow-x-auto
        [&_th]:px-3.5 [&_th]:py-2.5 [&_th]:border-b [&_th]:border-line [&_th]:bg-soft [&_th]:font-semibold [&_th]:text-mute
        [&_td]:px-3.5 [&_td]:py-2.5 [&_td]:border-b [&_td]:border-line [&_tr:last-child>td]:border-b-0
        ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function MarkdownInline({
  content,
  mentionNames = EMPTY_MENTION_NAMES,
  className = "",
}: {
  content: string;
  mentionNames?: string[];
  className?: string;
}) {
  const html = useMemo(() => {
    return marked.parseInline(stripScriptTags(content), {
      gfm: true,
      renderer: getRenderer(mentionNames),
    }) as string;
  }, [content, mentionNames]);

  return (
    <span
      className={`break-words [overflow-wrap:anywhere] ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
