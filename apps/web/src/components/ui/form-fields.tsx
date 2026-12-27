import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { AlertTriangle } from "lucide-react";
import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";

const FIELD_CLASS =
  "w-full rounded-field border bg-card text-ink outline-none focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-60";

function fieldClass(error: boolean | undefined) {
  return `${FIELD_CLASS} ${error ? "border-bad-ink" : "border-line"}`;
}

export function FieldShell({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: ReactNode;
  htmlFor: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label className="mb-1.5 ml-1 block font-bold" htmlFor={htmlFor}>
        {label}
        {hint ? <span className="block text-small font-normal text-mute">{hint}</span> : null}
      </label>
      {children}
      {error ? (
        <p role="alert" className="mx-1 mt-1.5 flex items-center gap-1.5 text-sub font-semibold text-bad-ink">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{withSettingsLinks(error)}</span>
        </p>
      ) : null}
    </div>
  );
}

export function TextInput({ className = "", error, ...props }: InputHTMLAttributes<HTMLInputElement> & { error?: boolean }) {
  return <input {...props} aria-invalid={error || undefined} className={`h-11.5 px-4 ${fieldClass(error)} ${className}`} />;
}

export function TextArea({ className = "", error, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { error?: boolean }) {
  return <textarea {...props} aria-invalid={error || undefined} className={`block px-4 py-3 ${fieldClass(error)} ${className}`} />;
}
