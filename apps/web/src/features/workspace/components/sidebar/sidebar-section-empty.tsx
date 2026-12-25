"use client";

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

export function SidebarSectionEmpty({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-1">
      <p className="text-small text-mute">{message}</p>
      <Button kind="card" size="xs" onClick={onAction}>
        <Plus aria-hidden="true" />
        {actionLabel}
      </Button>
    </div>
  );
}
