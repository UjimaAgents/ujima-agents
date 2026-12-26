import { mkdir, readFile, stat, writeFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DiscoveredModel } from "@ujima/shared";

interface CatalogEntry { release_date?: string; tool_call?: boolean; status?: string }
type Catalog = Record<string, { models?: Record<string, CatalogEntry> }>;
let catalog: Catalog = {};
let nextRefresh = 0;
const cacheDir = join(process.env.UJIMA_HOME || join(homedir(), ".ujima"), "cache");
const cacheFile = join(cacheDir, "model-releases.json");
const dayMs = 86_400_000;
let loaded = false;
let pending: Promise<Catalog> | undefined;

// Only fetch the public index. Provider credentials, installed model IDs and
// organization information never leave the machine in this request.
async function releases(): Promise<Catalog> {
  if (Date.now() < nextRefresh) return catalog;
  if (pending) return pending;
  pending = (async () => {
    try {
      if (!loaded) {
        loaded = true;
        try {
          const info = await stat(cacheFile);
          const cached = JSON.parse(await readFile(cacheFile, "utf8")) as Catalog;
          if (cached?.openai?.models && cached.anthropic?.models) {
            catalog = cached;
            nextRefresh = info.mtimeMs + dayMs;
            if (nextRefresh > Date.now()) return catalog;
          }
        } catch {
          /* Cold start */
        }
      }
      const response = await fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(18000) });
      if (!response.ok) throw new Error("Catalog unavailable");
      const data = (await response.json()) as Catalog;
      if (!data?.openai?.models || !data.anthropic?.models) throw new Error("Incomplete catalog");
      catalog = data;
      nextRefresh = Date.now() + dayMs;
      try {
        await mkdir(cacheDir, { recursive: true });
        const temp = cacheFile + "." + process.pid;
        await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
        await rename(temp, cacheFile);
      } catch {
        /* The in-memory copy still works with a read-only home. */
      }
    } catch {
      nextRefresh = Date.now() + 300_000;
    } finally {
      pending = undefined;
    }
    return catalog;
  })();
  return pending;
}

export function releaseDay(value: unknown): string | undefined {
  if (typeof value === "number" && value > 0 && value < 1e11) {
    return new Date(value * 1000).toISOString().slice(0, 10);
  }
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return;
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? day : undefined;
}

async function codexModels(): Promise<DiscoveredModel[]> {
  try {
    const path = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json");
    const { models } = JSON.parse(await readFile(path, "utf8")) as { models: { slug: string; visibility?: string }[] };
    return models.filter((m) => m.visibility !== "hide" && typeof m.slug === "string").map((m) => ({ id: m.slug }));
  } catch {
    return [];
  }
}

const sources: Record<string, string> = {
  "openai-codex": "openai",
  "anthropic-claude-code": "anthropic",
  ollama: "ollama-cloud",
  kimi: "moonshotai",
  zhipu: "zhipuai",
};

export async function withReleases(kind: string, models: DiscoveredModel[]): Promise<DiscoveredModel[]> {
  if (kind === "openai-codex") models = await codexModels();
  if (!models.length && kind !== "anthropic-claude-code") return [];
  const entries = (await releases())[sources[kind] ?? kind]?.models ?? {};
  // Claude Code has no account listing. Show public tool-capable choices.
  if (kind === "anthropic-claude-code") {
    models = Object.entries(entries)
      .filter(([, entry]) => entry.tool_call && entry.status !== "deprecated")
      .map(([id]) => ({ id }));
  }
  return models.map((model) => {
    const id = kind === "ollama" ? model.id.replace(/:(latest|cloud)$/, "") : model.id;
    const releasedAt = releaseDay(entries[id]?.release_date) ?? model.releasedAt;
    return releasedAt ? { ...model, releasedAt } : model;
  });
}

export async function publicModels(kind: string): Promise<DiscoveredModel[]> {
  const entries = (await releases())[sources[kind] ?? kind]?.models ?? {};
  return Object.entries(entries)
    .filter(([, entry]) => entry.status !== "deprecated" && entry.tool_call !== false)
    .map(([id, entry]) => ({ id, releasedAt: releaseDay(entry.release_date) }));
}
