import Link from "next/link";
import { Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

const KINDS = {
  /** The one main action of a screen, card or dialog. */
  main: "bg-accent text-white hover:bg-accent-strong",
  soft: "bg-fill text-ink hover:bg-fill-strong",
  /** A soft button on a gray surface. */
  card: "bg-card text-ink hover:bg-fill-strong",
  ghost: "text-mute hover:bg-fill hover:text-ink",
  /** A red main action. Use `soft` for the button that only opens the question. */
  danger: "bg-red-700 text-white hover:bg-red-800",
} as const;

const SIZES = {
  xs: "h-8 gap-1.5 px-3 text-small [&_svg]:size-3.5",
  sm: "h-9.5 gap-1.5 px-4 text-sub [&_svg]:size-4",
  md: "h-11 gap-2 px-5 [&_svg]:size-4.5",
  lg: "h-12 gap-2 px-6 [&_svg]:size-4.5",
} as const;

const BASE =
  "inline-flex shrink-0 items-center justify-center rounded-full font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Renders a link with the same look. */
  href?: string;
};

function Pressable({ href, disabled, className, children, title, ...props }: ButtonProps) {
  if (href !== undefined) {
    return (
      <Link href={href} target={href.startsWith("http") ? "_blank" : undefined} title={title} aria-label={props["aria-label"]} aria-disabled={disabled} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" {...props} title={title} disabled={disabled} className={className}>
      {children}
    </button>
  );
}

/** `className` is for layout only (width, margin, order). */
export function Button({
  kind = "main",
  size = "md",
  busy = false,
  disabled,
  className = "",
  children,
  ...props
}: ButtonProps & { kind?: keyof typeof KINDS; size?: keyof typeof SIZES; /** Shows a spinner and blocks clicks. */ busy?: boolean }) {
  return (
    <Pressable
      {...props}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`${BASE} ${SIZES[size]} ${KINDS[kind]} ${className}`}
    >
      {busy ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" /> : null}
      {children}
    </Pressable>
  );
}

const ICON_SIZES = { sm: "size-8 [&_svg]:size-4", md: "size-10 [&_svg]:size-4.5" } as const;

/** A round button with only an icon. `label` names it for the tooltip and for screen readers. */
export function IconButton({
  label,
  size = "md",
  kind = "ghost",
  className = "",
  children,
  ...props
}: Omit<ButtonProps, "title"> & { label: string; size?: keyof typeof ICON_SIZES; kind?: keyof typeof KINDS; children: ReactNode }) {
  return (
    <Pressable {...props} title={label} aria-label={label} className={`${BASE} ${ICON_SIZES[size]} ${KINDS[kind]} ${className}`}>
      {children}
    </Pressable>
  );
}
