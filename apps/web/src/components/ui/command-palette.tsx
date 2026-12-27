"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MessageSquare, Search } from "lucide-react";
import { Tile } from "./parts";

export interface SearchResult {
  id: string;
  type: "channel" | "agent" | "task" | "file" | "setting" | "message";
  label: string;
  subtitle?: string;
  /** A face or an icon. */
  leading?: ReactNode;
  onSelect: () => void;
}

interface CommandPaletteProps {
  results: SearchResult[];
  /** Finds messages, files and tasks for the typed text. Runs when the typing pauses. */
  search: (query: string, signal: AbortSignal) => Promise<SearchResult[]>;
  onClose: () => void;
}

const GROUPS: [SearchResult["type"], string][] = [
  ["channel", "Channels"],
  ["agent", "Agents"],
  ["task", "Tasks"],
  ["file", "Files"],
  ["setting", "Settings"],
  ["message", "Messages"],
];

/** Underlines the typed words. */
function marked(text: string, query: string): ReactNode {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return text;
  const end = at + query.length;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent text-inherit underline decoration-2">{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}

export function CommandPalette({ results, search, onClose }: CommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const [messages, setMessages] = useState<{ query: string; results: SearchResult[]; error?: string }>({
    query: "",
    results: [],
  });
  const messageQuery = query.trim();
  const searching = messages.query !== messageQuery;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let found: SearchResult[] = [];
      let error: string | undefined;
      try {
        if (messageQuery) found = await search(messageQuery, controller.signal);
      } catch (err) {
        error = err instanceof Error ? err.message : "Unable to search messages.";
      }
      if (!controller.signal.aborted) setMessages({ query: messageQuery, results: found, error });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [messageQuery, search]);

  const filtered = useMemo(() => {
    const q = messageQuery.toLowerCase();
    const found = !q
      ? results.filter((r) => r.type !== "setting")
      : [
          ...results.filter((r) => r.label.toLowerCase().includes(q) || r.subtitle?.toLowerCase().includes(q)),
          ...(searching ? [] : messages.results),
        ];
    // The order on screen is the order of the arrow keys.
    return GROUPS.flatMap(([type]) => found.filter((result) => result.type === type));
  }, [results, messageQuery, messages, searching]);

  const activeIndex =
    filtered.length === 0 ? 0 : Math.min(selectedIndex, filtered.length - 1);

  useEffect(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  useEffect(() => {
    listRef.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, filtered.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Enter" && filtered[activeIndex]) {
        e.preventDefault();
        filtered[activeIndex].onSelect();
        onClose();
      }
    },
    [activeIndex, filtered, onClose],
  );

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-start justify-center px-3 pt-[12vh] text-ink"
      role="dialog"
      aria-modal="true"
      aria-label="Search"
    >
      <div className="absolute inset-0 bg-zinc-950/40" onClick={() => onClose()} />
      <div className="relative flex max-h-[76vh] w-full max-w-160 flex-col gap-3.5 rounded-panel bg-card p-3 shadow-2xl">
        <div className="flex h-13 shrink-0 items-center gap-3 border-b border-line px-3.5 text-faint">
          <Search className="size-5 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search chats, files, tasks and settings"
            aria-label="Search chats, files, tasks and settings"
            className="min-w-0 flex-1 bg-transparent text-lg text-ink outline-none focus-visible:outline-0!"
          />
          <kbd className="font-sans text-small">Esc</kbd>
        </div>
        {messages.error && !searching ? (
          <p role="alert" className="px-3 text-small text-bad-ink">
            {messages.error}
          </p>
        ) : null}
        <div ref={listRef} className="min-h-0 overflow-y-auto">
          {filtered.length === 0 ? (
            <p className="py-8 text-center text-mute">
              {searching ? "Searching..." : messageQuery ? "No results found." : "Start typing to search."}
            </p>
          ) : (
            filtered.map((result, index) => {
              const selected = index === activeIndex;
              return (
                <Fragment key={result.id}>
                  {result.type !== filtered[index - 1]?.type ? (
                    <h3 className="px-3 pt-2 pb-1 text-label text-mute first:pt-0">
                      {GROUPS.find(([type]) => type === result.type)?.[1]}
                    </h3>
                  ) : null}
                  <button
                    type="button"
                    data-active={selected || undefined}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => {
                      result.onSelect();
                      onClose();
                    }}
                    className={`flex w-full items-center gap-3 rounded-[18px] px-3 py-2 text-left ${selected ? "bg-tint-strong" : ""}`}
                  >
                    {result.leading ?? <Tile icon={MessageSquare} />}
                    <span className="min-w-0 flex-1 leading-5">
                      <strong className="block truncate">{marked(result.label, messageQuery)}</strong>
                      {result.subtitle ? (
                        <span className="block truncate text-small text-mute">{marked(result.subtitle, messageQuery)}</span>
                      ) : null}
                    </span>
                    {selected ? <span className="text-sub text-mute max-md:hidden">Enter</span> : null}
                  </button>
                </Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
