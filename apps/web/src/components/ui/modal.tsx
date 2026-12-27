"use client";

import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./button";

export function Modal({
  isOpen,
  onClose,
  title,
  actions,
  children,
  footer,
  contentClassName = "max-w-140",
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** Next to the close button. */
  actions?: ReactNode;
  children: ReactNode;
  /** The buttons. They stay in view while the content scrolls. */
  footer?: ReactNode;
  contentClassName?: string;
}) {
  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 text-ink sm:p-4">
      <div className="absolute inset-0 bg-zinc-950/40 motion-safe:animate-in dark:bg-zinc-950/65" onClick={onClose} aria-hidden="true" />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative flex max-h-full w-full flex-col rounded-panel bg-card shadow-2xl motion-safe:animate-in ${contentClassName}`}
      >
        <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-3">
          <h2 className="min-w-0 flex-1 text-title">{title}</h2>
          {actions}
          <IconButton label="Close" onClick={onClose} className="-mr-2.5">
            <X />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6">{children}</div>
        {footer ? <footer className="flex shrink-0 flex-wrap justify-end gap-2 px-6 pb-6">{footer}</footer> : null}
      </section>
    </div>,
    document.body,
  );
}
