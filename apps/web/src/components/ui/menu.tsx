"use client";

import Link from "next/link";
import { Check, Ellipsis } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { IconButton } from "./button";

const CloseMenu = createContext<() => void>(() => undefined);

/** A button that opens a small panel. Escape, a click outside and a choice close it. */
export function Menu({
  trigger,
  label,
  align = "end",
  side = "bottom",
  className = "",
  panelClassName = "w-70",
  children,
}: {
  /** Spread the given props on the button that opens the menu. */
  trigger: (props: { onClick: () => void; "aria-expanded": boolean; "aria-haspopup": "true" }) => ReactNode;
  label: string;
  align?: "start" | "end";
  side?: "top" | "bottom";
  className?: string;
  panelClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={root} className={`relative ${className}`}>
      {trigger({ onClick: () => setOpen((value) => !value), "aria-expanded": open, "aria-haspopup": "true" })}
      {open ? (
        <div
          role="group"
          aria-label={label}
          className={`absolute z-50 max-h-[70vh] overflow-y-auto rounded-group border border-line bg-card p-1.5 text-ink shadow-xl ${
            align === "end" ? "right-0" : "left-0"
          } ${side === "top" ? "bottom-full mb-2" : "top-full mt-2"} ${panelClassName}`}
        >
          <CloseMenu.Provider value={() => setOpen(false)}>{children}</CloseMenu.Provider>
        </div>
      ) : null}
    </div>
  );
}

/** The "⋯" at the end of a row. */
export function MoreMenu({ name, disabled, children }: { name: string; disabled?: boolean; children: ReactNode }) {
  const label = `More for ${name}`;
  return (
    <Menu
      label={label}
      panelClassName="w-56"
      trigger={(props) => (
        <IconButton {...props} label={label} disabled={disabled}>
          <Ellipsis />
        </IconButton>
      )}
    >
      {children}
    </Menu>
  );
}

export function MenuItem({
  icon,
  children,
  description,
  right,
  selected,
  danger,
  disabled,
  keepOpen = false,
  href,
  onClick,
}: {
  icon?: ReactNode;
  children: ReactNode;
  description?: ReactNode;
  right?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  keepOpen?: boolean;
  href?: string;
  onClick?: () => void;
}) {
  const close = useContext(CloseMenu);
  const className = `flex w-full items-center gap-3 rounded-[14px] px-3 py-2 text-left hover:bg-fill disabled:opacity-50 [&_svg]:size-4.5 [&_svg]:shrink-0 ${
    selected ? "bg-tint-strong text-accent-ink" : danger ? "text-bad-ink" : ""
  }`;
  const content = (
    <>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{children}</span>
        {description ? <span className="block text-small text-mute">{description}</span> : null}
      </span>
      {right ? <span className="text-small text-mute">{right}</span> : null}
      {selected ? <Check aria-hidden="true" /> : null}
    </>
  );
  const choose = () => {
    if (!keepOpen) close();
    onClick?.();
  };
  return href ? (
    <Link href={href} onClick={choose} className={className}>
      {content}
    </Link>
  ) : (
    <button type="button" aria-pressed={selected} disabled={disabled} onClick={choose} className={className}>
      {content}
    </button>
  );
}

export function MenuLine() {
  return <hr className="mx-3 my-1.5 border-line" />;
}
