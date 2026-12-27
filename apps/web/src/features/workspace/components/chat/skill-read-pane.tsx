"use client";

import { useState } from "react";
import { Markdown } from "../markdown";
import { ExpandableRow, ToolPane } from "./primitives";

interface SkillReadPaneProps {
  skillName: string;
  pluginName?: string;
  /** The raw <loaded_skill>...</loaded_skill> block returned by the tool, or a brief error string. */
  output?: string;
  status: "success" | "running" | "failed";
}

function parseLoadedSkillBlock(raw: string): {
  name?: string;
  instructions?: string;
  error?: string;
} {
  if (!raw) return {};

  const cleanText = (value?: string) => {
    const cleaned = value?.replace(/^\s*>\s*$/gm, "").trim();
    return cleaned || undefined;
  };

  // Error case — tool returned { error: "..." }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.error === "string") return { error: cleanText(parsed.error) };
  } catch {
    // not JSON — may be the XML block
  }

  const extract = (tag: string) => {
    const match = raw.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    return cleanText(match?.[1]);
  };

  // The lines at the top name and describe the skill. As Markdown they turn into one big heading.
  const instructions = cleanText(extract("instructions")?.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, ""));
  return {
    name: extract("name"),
    instructions,
  };
}

export function SkillReadPane({
  skillName,
  pluginName,
  output,
  status,
}: SkillReadPaneProps) {
  const [open, setOpen] = useState(false);
  const parsed = output ? parseLoadedSkillBlock(output) : {};
  const title = parsed.name ?? skillName;
  const instructions = parsed.instructions;
  const isError = status === "failed" || !!parsed.error;
  const rawOutput = output?.replace(/^\s*>\s*$/gm, "").trim();
  const showRawOutput = !!rawOutput && (!instructions || isError);

  return (
    <ExpandableRow
      expanded={open}
      onToggle={(e) => {
        e.stopPropagation();
        setOpen(!open);
      }}
      header={`Read skill ${title}`}
      trailing={isError ? <span className="font-bold text-bad-ink">Couldn’t read</span> : status === "running" ? "Reading…" : null}
    >
      <ToolPane title="SKILL.md" meta={pluginName ? `from ${pluginName}` : undefined} tone={isError ? "error" : "default"}>
        {instructions ? (
          <Markdown
            content={instructions}
            className="trace-step-text-sm whitespace-normal font-sans !leading-5 [&_:is(p,ul,ol)]:!my-1.5 [&_li]:!my-0.5 [&_:is(h1,h2,h3)]:!mt-3 [&_:is(h1,h2,h3)]:!mb-1 [&_:is(h1,h2,h3)]:!text-[length:inherit]"
          />
        ) : null}
        {parsed.error ? <p>{parsed.error}</p> : null}
        {showRawOutput ? <pre className="whitespace-pre-wrap">{rawOutput}</pre> : null}
      </ToolPane>
    </ExpandableRow>
  );
}
