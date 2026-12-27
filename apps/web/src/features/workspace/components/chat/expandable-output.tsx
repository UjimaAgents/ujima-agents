"use client";

import { useState, useRef, useEffect, useCallback, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";

const TRUNCATED_HEIGHT = 280;

// Expansion survives unmount (virtualized rows) when a stable storageKey is given.
const expansionCache = new Map<string, boolean>();

export function ExpandableOutput({
  children,
  className = "",
  storageKey,
}: {
  children: ReactNode;
  className?: string;
  storageKey?: string;
}) {
  const [isExpanded, setIsExpandedState] = useState(() =>
    storageKey ? expansionCache.get(storageKey) ?? false : false,
  );
  const setIsExpanded = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      setIsExpandedState((prev) => {
        const next = typeof value === "function" ? value(prev) : value;
        if (storageKey) expansionCache.set(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );
  const [needsTruncation, setNeedsTruncation] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const update = () => {
      setNeedsTruncation(el.scrollHeight > TRUNCATED_HEIGHT + 4);
    };
    update();

    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={`relative min-w-0 max-w-full ${className}`}>
      <div
        ref={contentRef}
        className={`${isExpanded ? "overflow-x-auto" : "overflow-hidden"} ${
          !isExpanded && needsTruncation ? "[mask-image:linear-gradient(to_bottom,black_70%,transparent)]" : ""
        }`}
        style={!isExpanded ? { maxHeight: TRUNCATED_HEIGHT } : undefined}
      >
        {children}
      </div>
      {needsTruncation || isExpanded ? (
        <div className={`flex justify-center font-sans ${isExpanded ? "py-1.5" : "absolute inset-x-0 bottom-1"}`}>
          <Button kind="soft" size="xs" aria-expanded={isExpanded} onClick={() => setIsExpanded(!isExpanded)}>
            {isExpanded ? "Show less" : "Show more"}
            {isExpanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
