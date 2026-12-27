import { Loader2, Search, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

const CHIP_TONES = {
  neutral: "bg-fill text-mute",
  good: "bg-good text-good-ink",
  bad: "bg-bad text-bad-ink",
  /** The owner must act, or it is selected. */
  you: "bg-tint-strong text-accent-ink",
} as const;

/** A status word. The color only repeats what the word says. */
export function Chip({ tone = "neutral", children }: { tone?: keyof typeof CHIP_TONES; children: ReactNode }) {
  return (
    <span className={`inline-flex h-6.5 items-center gap-1 rounded-full px-2.75 text-small font-bold whitespace-nowrap [&_svg]:size-3.5 ${CHIP_TONES[tone]}`}>
      {children}
    </span>
  );
}

/** Unread and waiting numbers. Never show a zero. */
export function Count({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5.5 min-w-5.5 items-center justify-center rounded-full bg-accent px-1.5 text-label font-bold text-white">
      {children}
    </span>
  );
}

/** The gray icon square at the start of a row. */
export function Tile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-10.5 shrink-0 items-center justify-center rounded-[14px] bg-fill text-mute">
      <Icon className="size-5" aria-hidden="true" />
    </span>
  );
}

/** One rounded box with a line between its rows. */
export function Group({ children, label, className = "" }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <div role="list" aria-label={label} className={`divide-y divide-line rounded-group border border-line ${className}`}>
      {children}
    </div>
  );
}

export function Row({
  leading,
  primary,
  secondary,
  badge,
  actions,
  className = "",
}: {
  leading?: ReactNode;
  primary: ReactNode;
  secondary?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div role="listitem" className={`flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-4 py-3.25 ${className}`}>
      {leading}
      <div className="min-w-0 flex-[1_1_200px] leading-[21px]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-bold">
          {primary}
          {badge}
        </div>
        {secondary ? <div className="text-sub break-words text-mute">{secondary}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/** A part of a page: a noun as its title, one line of purpose, its actions, its content. */
export function Section({
  title,
  description,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex flex-col gap-3 ${className}`}>
      {title || actions ? (
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title ? <h2 className="text-section">{title}</h2> : null}
            {description ? <p className="text-sub text-mute">{description}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  id,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`h-8 w-13 shrink-0 rounded-full p-1 disabled:opacity-50 ${checked ? "bg-accent" : "bg-faint"}`}
    >
      <span className={`block size-6 rounded-full bg-white transition-transform motion-reduce:transition-none ${checked ? "translate-x-5" : ""}`} />
    </button>
  );
}

/** Two to five views of the same thing. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className = "",
}: {
  options: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`inline-flex flex-wrap rounded-group bg-fill p-1 ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="h-9 flex-auto rounded-full px-4 text-sub font-medium whitespace-nowrap text-mute hover:text-ink aria-pressed:bg-card aria-pressed:font-bold aria-pressed:text-ink"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  id,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  /** Also names the field for screen readers. */
  placeholder: string;
  id?: string;
  className?: string;
}) {
  return (
    <label className={`flex h-11.5 items-center gap-2.5 rounded-full border border-line bg-card px-4 text-faint focus-within:border-accent focus-within:ring-1 focus-within:ring-accent ${className}`}>
      <Search className="size-4.5 shrink-0" aria-hidden="true" />
      <input
        id={id}
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-ink outline-none!"
      />
    </label>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2.5 py-16 text-mute">
      <Loader2 className="size-5 motion-safe:animate-spin" aria-hidden="true" />
      {label}
    </div>
  );
}
