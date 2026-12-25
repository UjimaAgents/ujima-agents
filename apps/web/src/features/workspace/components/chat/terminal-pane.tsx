import { ToolPane } from "./primitives";

export function TerminalPane({
  className = "",
  cwd,
  commandLine,
  output,
  outputPlaceholder,
  outputTone = "default",
  storageKey,
}: {
  className?: string;
  /** Stable identity — keeps expand/collapse state across virtualized unmounts. */
  storageKey?: string;
  cwd: string;
  /** Command without leading `$`; the pane renders the prompt. */
  commandLine: string;
  /** Captured stdout/stderr (or error text). */
  output?: string;
  /** Shown when `output` is empty (e.g. pending approval or in-flight tool). */
  outputPlaceholder?: string;
  outputTone?: "default" | "error";
}) {
  const trimmed = output?.trim();

  return (
    <ToolPane
      className={className}
      storageKey={storageKey}
      tone={outputTone}
      meta={cwd}
      title={
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(commandLine);
          }}
          className="text-left font-medium break-all hover:text-accent-ink"
          title="Click to copy command"
        >
          $ {commandLine}
        </button>
      }
    >
      {trimmed || (outputPlaceholder ? <span className="text-faint">{outputPlaceholder}</span> : null)}
    </ToolPane>
  );
}
