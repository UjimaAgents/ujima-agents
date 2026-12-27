"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { IconButton } from "@/components/ui/button";

/** A terminal command with a copy button. */
export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(command).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="flex items-center gap-1.5 rounded-[14px] border border-line bg-card py-0.5 pr-1 pl-3.5">
      <code className="min-w-0 flex-1 py-1.5 font-mono text-small break-words select-all">{command}</code>
      <IconButton label={copied ? "Copied" : "Copy the command"} onClick={copy}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </IconButton>
      <span role="status" className="sr-only">{copied ? "Copied" : ""}</span>
    </div>
  );
}
