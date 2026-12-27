"use client";
import { useState, useRef, useEffect, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Check } from "lucide-react";
import { listItemIdle, listItemSelected } from "@/lib/list-item-styles";

export interface SelectOption {
  value: string;
  /** Shown in the dropdown list */
  label: string;
  /** Shown on the closed trigger when selected; defaults to `label` */
  selectedLabel?: string;
  /** For example an agent face */
  leading?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps {
  id?: string;
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  size?: "default" | "sm";
  disabled?: boolean;
  ariaLabel?: string;
  menuPlacement?: "down" | "up";
  menuClassName?: string;
}

const triggerSizeClass = {
  default: "h-11.5 rounded-field px-4",
  sm: "h-9.5 rounded-full px-3.5 text-sub",
} as const;

export function Select({
  id,
  value,
  onChange,
  options,
  placeholder = "Select an option",
  className = "",
  size = "default",
  disabled = false,
  ariaLabel,
  menuPlacement = "down",
  menuClassName = "",
}: SelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(
    null,
  );

  const selectedOption = options.find((opt) => opt.value === value);
  const portalTarget = typeof document === "undefined" ? null : document.body;

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside, true);
    return () => document.removeEventListener("mousedown", handleClickOutside, true);
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    function updateMenuPosition() {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMenuStyle({
        top: menuPlacement === "up" ? rect.top : rect.bottom,
        left: rect.left,
        minWidth: rect.width,
        transform:
          menuPlacement === "up"
            ? "translateY(calc(-100% - 4px))"
            : "translateY(4px)",
      });
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=option]:enabled") ?? [])];
        const step = event.key === "ArrowDown" ? 1 : -1;
        const from = items.indexOf(document.activeElement as HTMLElement);
        items.at(from < 0 && step < 0 ? -1 : (from + step) % items.length)?.focus();
      }
    }

    updateMenuPosition();
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [isOpen, menuPlacement]);

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        disabled={disabled}
        aria-label={ariaLabel ?? placeholder}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        className={`flex w-full items-center gap-2.5 border border-line bg-card text-left text-ink disabled:opacity-50 ${triggerSizeClass[size]}`}
      >
        {selectedOption?.leading}
        <span className={`min-w-0 flex-1 truncate ${selectedOption ? "" : "text-faint"}`}>
          {selectedOption ? (selectedOption.selectedLabel ?? selectedOption.label) : placeholder}
        </span>
        <ChevronDown
          className={`size-4 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
        />
      </button>

      {isOpen &&
        menuStyle &&
        portalTarget &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className={`fixed z-[220] max-h-72 overflow-auto rounded-group border border-line bg-card p-1.5 text-ink shadow-xl ${menuClassName}`}
            style={menuStyle}
          >
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                disabled={option.disabled}
                onClick={() => {
                  onChange({ target: { value: option.value } });
                  setIsOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-[14px] px-3 py-2 text-left disabled:opacity-50 ${
                  option.value === value ? listItemSelected : listItemIdle
                }`}
              >
                {option.leading}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.value === value && <Check className="size-4 shrink-0" />}
              </button>
            ))}
          </div>,
          portalTarget,
        )}
    </div>
  );
}
