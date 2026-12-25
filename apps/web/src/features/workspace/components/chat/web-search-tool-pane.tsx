import { ExternalLink } from "lucide-react";
import { sanitizeUrl } from "../markdown";
import { ToolPane } from "./primitives";

export interface WebSearchResultRow {
  title: string;
  url: string;
  snippet: string;
  source: string;
  rank: number;
}

export function WebSearchToolPane({
  className = "",
  query,
  site,
  status,
  source,
  results,
  storageKey,
}: {
  className?: string;
  query: string;
  site?: string;
  status: "streaming" | "completed";
  source: string;
  results: WebSearchResultRow[];
  storageKey?: string;
}) {
  const meta = [site && `site:${site}`, source, status === "streaming" && "Searching…"].filter(Boolean).join(", ");

  return (
    <ToolPane className={className} storageKey={storageKey} title={query} meta={meta}>
      {results.length === 0 ? (
        <span className="text-faint">{status === "streaming" ? "Searching…" : "No results"}</span>
      ) : (
        <ul className="space-y-2 font-sans text-small whitespace-normal">
          {results.map((result) => {
            const safeUrl = sanitizeUrl(result.url);

            return (
              <li key={`${result.rank}:${result.url}`}>
                {safeUrl ? (
                  <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="font-bold hover:underline">
                    {result.title}
                    <ExternalLink className="ml-1 inline size-3.5 text-faint" aria-hidden />
                  </a>
                ) : (
                  <span className="font-bold">{result.title}</span>
                )}
                <span className="ml-1.5 text-label text-faint">{result.source}</span>
                {result.snippet ? <p className="text-mute">{result.snippet}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
    </ToolPane>
  );
}
