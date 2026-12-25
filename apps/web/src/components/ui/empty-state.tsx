import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** Says what belongs here and gives the first step. Put agent faces in `picture` when agents do the work. */
export function EmptyState({
  icon: Icon,
  picture,
  title,
  description,
  action,
}: {
  icon?: LucideIcon;
  picture?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-80 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      {picture ? <div className="mb-2.5 flex items-center gap-2">{picture}</div> : null}
      {Icon ? (
        <span className="mb-2.5 flex size-16 items-center justify-center rounded-group bg-fill text-mute">
          <Icon className="size-7" aria-hidden="true" />
        </span>
      ) : null}
      <h2 className="text-title">{title}</h2>
      {description ? <p className="max-w-105 text-balance text-mute">{description}</p> : null}
      {action ? <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
