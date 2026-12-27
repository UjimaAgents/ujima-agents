import { mkdir, readFile, stat, writeFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { DiscoveredModel, ReasoningEffort, ReasoningModes } from "@ujima/shared";

interface CatalogEntry {
  name?: string;
  release_date?: string;
  tool_call?: boolean;
  status?: string;
  cost?: { input?: number; output?: number };
  modalities?: { output?: string[] };
  reasoning_options?: { type: string; values?: string[] }[];
}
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
  if (typeof value === "number" && value > 0 && value < 1e14) {
    // Poe counts milliseconds, all others seconds.
    return new Date(value < 1e11 ? value * 1000 : value).toISOString().slice(0, 10);
  }
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return;
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? day : undefined;
}

interface CodexModel {
  slug: string;
  visibility?: string;
  default_reasoning_level?: string;
  supported_reasoning_levels?: { effort: string; description?: string }[];
  /** What "ultra" sends. */
  multi_agent_reasoning_effort?: string | null;
}
interface CodexModels {
  client_version?: string;
  models: CodexModel[];
}

/** The list that Codex sent last. */
let liveCodexModels: CodexModel[] = [];

const shownModels = ({ models }: CodexModels) =>
  models.filter((m) => m.visibility !== "hide" && typeof m.slug === "string");

/** Keeps the list that Codex just sent. One in another shape does not count. */
export function keepCodexModels(answer: unknown): void {
  try {
    liveCodexModels = shownModels(answer as CodexModels);
  } catch {
    liveCodexModels = [];
  }
}

/** The list that the Codex program saved on this computer. */
export async function savedCodexModels(): Promise<CodexModels> {
  try {
    const path = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json");
    const saved = JSON.parse(await readFile(path, "utf8")) as CodexModels;
    return Array.isArray(saved.models) ? saved : { models: [] };
  } catch {
    return { models: [] };
  }
}

const codexModels = async () => (liveCodexModels.length ? liveCodexModels : shownModels(await savedCodexModels()));

const sources: Record<string, string> = {
  "openai-codex": "openai",
  "anthropic-claude-code": "anthropic",
  ollama: "ollama-cloud",
  kimi: "moonshotai",
  zhipu: "zhipuai",
  // models.dev has other ids for these two than the ones they accept.
  poe: "",
  requesty: "",
};

export async function withReleases(kind: string, models: DiscoveredModel[]): Promise<DiscoveredModel[]> {
  if (kind === "openai-codex") models = (await codexModels()).map(({ slug }) => ({ id: slug }));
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
    const name = model.name ?? entries[id]?.name;
    return { ...model, ...(name && { name }), ...(releasedAt && { releasedAt }) };
  });
}

export async function publicModels(kind: string): Promise<DiscoveredModel[]> {
  const entries = (await releases())[sources[kind] ?? kind]?.models ?? {};
  return Object.entries(entries)
    .filter(([, entry]) => entry.status !== "deprecated" && entry.tool_call !== false)
    .map(([id, entry]) => ({ id, name: entry.name, releasedAt: releaseDay(entry.release_date) }));
}

/** The entries of a provider as far as they are known after `patience` ms, because a person waits for the answer. */
async function entriesNow(kind: string, patience = 1_000): Promise<Record<string, CatalogEntry>> {
  await Promise.race([releases(), wait(patience, undefined, { ref: false })]);
  return catalog[sources[kind] ?? kind]?.models ?? {};
}

/**
 * The cheapest current model of a provider that can think a little: smaller ones judge badly, and one that
 * always thinks long is slow. Without such a model it is the cheapest one. Undefined while no prices are known.
 */
export async function cheapestModel(kind: string): Promise<string | undefined> {
  const [entries, ofLogin] = await Promise.all([entriesNow(kind), kind === "openai-codex" ? codexModels() : []]);
  const price = (id: string) => [entries[id]?.cost?.input ?? 0, entries[id]?.cost?.output ?? 0] as const;
  const models = Object.entries(entries)
    .filter(([id, { tool_call, status, modalities }]) =>
      price(id)[0] > 0 && tool_call && !status && modalities?.output?.join() === "text" &&
      (!ofLogin.length || ofLogin.some(({ slug }) => slug === id)))
    .map(([id]) => id)
    // A model for one profession costs the same as the plain one and has a longer name.
    .sort((a, b) => price(a)[0] - price(b)[0] || price(a)[1] - price(b)[1] || a.length - b.length);
  return models.find((id) => thinksLittle(entries[id])) ?? models[0];
}

const thinksLittle = (entry?: CatalogEntry) =>
  Boolean(entry?.reasoning_options?.some(({ type, values }) => type === "effort" && values?.includes("low")));

/**
 * Whether a model can be told to think little. Some models refuse a request that sets how much they think.
 * This comes before every decision, so it waits only for the list saved on this computer, not for a new one.
 */
export const canThinkLittle = async (kind: string, modelId: string) =>
  thinksLittle((await entriesNow(kind, 100))[modelId]);

/** What the adapter of Google can send. The other providers here take every level that they list. */
const GOOGLE_LEVELS = ["minimal", "low", "medium", "high"];
/** Only these get the choice. The others would want the thinking of each step back, which Ujima does not keep for them. */
const TAKES_EFFORT = new Set(["anthropic", "anthropic-claude-code", "openai", "openai-codex", "google", "meta"]);

/** The modes of a model, exactly as Codex, Claude Code or the provider lists them. */
export async function reasoningModes(kind: string, modelId: string, patience?: number): Promise<ReasoningModes> {
  if (!TAKES_EFFORT.has(kind)) return { modes: [] };
  if (kind === "openai-codex") {
    const model = (await codexModels()).find(({ slug }) => slug === modelId);
    const modes = (model?.supported_reasoning_levels ?? []).map(({ effort: id, description }) => ({ id, description }));
    return { modes, standard: model?.default_reasoning_level };
  }
  const options = (await entriesNow(kind, patience))[modelId]?.reasoning_options;
  const modes = (options?.find(({ type }) => type === "effort")?.values ?? [])
    .filter((id) => kind !== "google" || GOOGLE_LEVELS.includes(id))
    .map((id) => ({ id }));
  const isClaude = kind.startsWith("anthropic") && modes.some(({ id }) => id === "high");
  return { modes, ...(isClaude && { standard: "high" }) };
}

/**
 * What to send for the mode that a person chose. A run can land on another model than the choice was made for,
 * so a mode that this one does not have counts as no choice, and "none" as its lightest one.
 */
export async function effortToSend(kind: string, modelId: string, chosen?: ReasoningEffort): Promise<ReasoningEffort | undefined> {
  // Claude Code can turn the thinking off, though it lists no mode for that.
  if (kind === "anthropic-claude-code" && chosen === "none") return chosen;
  if (!chosen && kind !== "openai-codex") return undefined;
  const { modes, standard } = await reasoningModes(kind, modelId, 100);
  const ids = modes.map(({ id }) => id);
  const wanted = chosen === "extra_high" ? "xhigh" : chosen; // its name until December 2026
  const effort = ids.find((id) => id === wanted) ?? (wanted === "none" ? ids[0] : kind === "openai-codex" ? standard : undefined);
  if (kind !== "openai-codex") return effort;
  // These two are modes of Codex, not levels of the model. This is what Codex itself sends for them.
  if (effort === "persistent") return "disabled";
  if (effort !== "ultra") return effort;
  const team = (await codexModels()).find(({ slug }) => slug === modelId)?.multi_agent_reasoning_effort;
  const levels = ids.filter((id) => id !== "ultra" && id !== "persistent");
  return levels.find((id) => id === team) ?? levels.find((id) => id === "max") ?? levels.at(-1);
}
