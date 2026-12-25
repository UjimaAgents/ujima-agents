import { ToolPane } from "./primitives";

export interface GrepMatchRow {
  path: string;
  lineNumber: number;
  line: string;
}

export function GrepToolPane({
  className = "",
  query,
  path,
  count,
  limit,
  truncated,
  matches,
  storageKey,
}: {
  className?: string;
  query: string;
  path: string;
  count: number;
  limit: number;
  truncated?: boolean;
  matches: GrepMatchRow[];
  storageKey?: string;
}) {
  const found = count === 0 ? "No matches" : `${count} ${count === 1 ? "match" : "matches"}`;

  return (
    <ToolPane
      className={className}
      storageKey={storageKey}
      title={`Searched for "${query}"`}
      meta={`${path}, ${found}${truncated ? `, limit ${limit}` : ""}`}
    >
      {matches.length > 0 ? (
        <ul className="space-y-1.5">
          {matches.map((match) => (
            <li key={`${match.path}:${match.lineNumber}:${match.line}`}>
              <p className="truncate text-faint">
                {match.path}:{match.lineNumber}
              </p>
              <p>{match.line}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </ToolPane>
  );
}
