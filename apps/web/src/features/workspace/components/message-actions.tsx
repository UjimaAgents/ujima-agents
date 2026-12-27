import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Reply, Copy } from "lucide-react";
import { MenuItem } from "@/components/ui/menu";

export interface MessageActionsProps {
  x: number;
  y: number;
  messageContent: string;
  onReply: () => void;
  onClose: () => void;
}

export function MessageActions({
  x,
  y,
  messageContent,
  onReply,
  onClose,
}: MessageActionsProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const copy = () => {
    navigator.clipboard.writeText(messageContent).catch(() => {});
    onClose();
  };

  const menuWidth = 160;
  const menuHeight = 96;
  const left = Math.min(x, window.innerWidth - menuWidth - 8);
  const top = Math.min(y, window.innerHeight - menuHeight - 8);

  return createPortal(
    <div
      ref={ref}
      className="fixed z-[200] min-w-40 rounded-group border border-line bg-card p-1.5 text-ink shadow-xl"
      style={{ left, top }}
    >
      <MenuItem
        icon={<Reply aria-hidden="true" />}
        onClick={() => {
          onReply();
          onClose();
        }}
      >
        Reply
      </MenuItem>
      <MenuItem icon={<Copy aria-hidden="true" />} onClick={copy}>
        Copy text
      </MenuItem>
    </div>,
    document.body,
  );
}
