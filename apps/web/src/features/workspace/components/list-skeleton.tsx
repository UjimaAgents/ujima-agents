/** Loading placeholder: message bubbles, or the rows of a side panel. */
export function ListSkeleton({ variant = "rows" }: { variant?: "rows" | "conversation" }) {
  const conversation = variant === "conversation";
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-4 motion-safe:animate-pulse">
      {(conversation ? ["w-3/5", "w-2/5", "w-4/5", "w-1/2"] : ["w-full", "w-full", "w-full", "w-full"]).map((width, index) => (
        <div key={index} className="flex items-end gap-3.5">
          <div className="size-10 shrink-0 rounded-field bg-fill" />
          <div className={`${width} ${conversation ? "h-16 rounded-bubble" : "h-10 rounded-field"} bg-fill`} />
        </div>
      ))}
    </div>
  );
}
