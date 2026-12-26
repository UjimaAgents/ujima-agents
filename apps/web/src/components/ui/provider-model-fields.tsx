import { useEffect, useState, type KeyboardEvent } from "react";
import { Ban, Check, Search } from "lucide-react";
import type { DiscoverModelsResponse } from "@ujima/api-schema";
import { type DiscoveredModel } from "@ujima/shared/browser";
import { Select } from "@/components/ui/select";
import { FieldShell } from "@/components/ui/form-fields";
import { Chip } from "@/components/ui/parts";
import { PROVIDER_OPTIONS, normalizeProviderKey, providerLabelFromToken } from "@/features/providers/catalog";
import { isSuggested, modelChoice, modelsForProvider, searchModels, type ModelChoice } from "@/features/providers/model-choices";
import { clientFetchJson } from "@/lib/client-api";
import { listItemIdle, listItemSelected } from "@/lib/list-item-styles";

const COLUMNS = "grid w-full grid-cols-[minmax(0,1fr)_4rem_4.75rem_4.75rem] items-center gap-2 px-3.5 text-left";
const contextSize = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
const price = (value: number | undefined) =>
  value === undefined ? "" : `$${value.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;

/** A provider's own model list, or the reason why there is none. Undefined while it loads. */
type LiveModels = readonly DiscoveredModel[] | string | undefined;

export function ProviderModelFields({
  provider,
  model,
  onProviderChange,
  onModelChange,
  providerId = "provider",
  modelId = "model",
  orgId,
}: {
  provider: string;
  model: string;
  onProviderChange: (provider: string) => void;
  onModelChange: (model: string) => void;
  providerId?: string;
  modelId?: string;
  /** When set, the provider is asked for its own model list. */
  orgId?: string;
}) {
  const listing = useProviderModels(orgId, [provider])[normalizeProviderKey(provider)];
  const live = listing?.models;
  const keyLabel =
    provider === "ollama"
      ? "Connect Ollama"
      : listing?.needsConnection
        ? `Add ${providerLabelFromToken(provider)} key`
        : `Manage ${providerLabelFromToken(provider)}`;

  return (
    <div className="flex flex-col gap-4">
      <FieldShell label="Provider" htmlFor={providerId}>
        <Select
          id={providerId}
          value={provider}
          onChange={(event) => {
            onProviderChange(event.target.value);
            onModelChange("");
          }}
          placeholder="Select provider"
          options={PROVIDER_OPTIONS.map((option) => ({ value: option.token, label: option.label }))}
        />
      </FieldShell>
      <FieldShell label="Model" htmlFor={modelId}>
        <ModelField
          id={modelId}
          provider={provider}
          value={model}
          onChange={onModelChange}
          key={provider}
          live={orgId ? live : []}
        />
        {orgId && (listing?.needsConnection || typeof live === "string") && (
          <a
            href={`/settings/organization?tab=providers&provider=${encodeURIComponent(provider)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-1 mt-1 inline-flex items-center gap-1 text-sub font-bold text-accent-ink"
          >
            {keyLabel} <span aria-hidden="true">↗</span>
          </a>
        )}
      </FieldShell>
    </div>
  );
}

function ModelSections({ archived, count, change }: { archived: boolean; count: number; change: (archived: boolean) => void }) {
  return (
    <div className="flex gap-1 border-t border-line p-1" role="group" aria-label="Model sections">
      {[false, true].map((item) => (
        <button
          type="button"
          key={String(item)}
          aria-pressed={item === archived}
          onClick={() => change(item)}
          className="flex-1 rounded-full px-3 py-1.5 font-bold text-mute hover:bg-fill aria-pressed:bg-tint aria-pressed:text-accent-ink"
        >
          {item ? `Archived (${count})` : "Suggested"}
        </button>
      ))}
    </div>
  );
}

function useSections<T extends Pick<DiscoveredModel, "releasedAt" | "tools">>(items: T[], query: string) {
  const [section, setSection] = useState<boolean | undefined>(undefined);
  const suggested = items.filter((item) => isSuggested(item)).sort((a, b) => b.releasedAt!.localeCompare(a.releasedAt!));
  const older = items.filter((item) => !isSuggested(item));
  const archived = section ?? (!suggested.length && older.length > 0);
  return {
    visible: query.trim() ? [...suggested, ...older] : archived ? older : suggested,
    tabs: !query.trim() && <ModelSections archived={archived} count={older.length} change={setSection} />,
    archived,
  };
}

/** A table of models: search it, pick one, or use an id that is not in it. */
export function ModelField({
  id,
  provider,
  value,
  onChange,
  live,
  placeholder,
}: {
  id: string;
  provider: string;
  value: string;
  onChange: (model: string) => void;
  live: LiveModels;
  /** When set, the model is optional and "None" takes the choice back. */
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const models = live === undefined ? [] : modelsForProvider(provider, typeof live === "string" ? undefined : live);
  const chosen = models.find((model) => model.id === value);
  const found = new Set(searchModels(models.map(modelChoice), query).map((choice) => choice.value));
  const {
    visible: rows,
    tabs,
    archived,
  } = useSections(
    models.filter((model) => found.has(model.id)),
    query,
  );
  const typed = query.trim();
  const custom = typed && !rows.length && live !== undefined ? typed : "";
  const columns = models.some((model) => model.contextLength || model.inputPrice !== undefined);

  const choose = (model: string) => {
    onChange(model);
    setQuery("");
    document.getElementById(id)?.focus();
  };
  const textRow = (model: string, label: string) => (
    <button
      type="button"
      aria-pressed={model === value}
      onClick={() => choose(model)}
      className={`flex w-full items-center gap-2 border-t border-line px-3.5 py-2 text-left font-semibold ${
        model === value ? "bg-tint text-accent-ink" : "hover:bg-fill"
      }`}
    >
      {model === value ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );

  return (
    <div
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          const first = typed && (rows[0]?.id ?? custom);
          if (first) choose(first);
        }
        moveBetweenRows(event);
      }}
    >
      <div className="overflow-hidden rounded-group border border-line bg-card text-small focus-within:border-accent">
        <div className="flex h-11.5 items-center gap-2.5 px-3.5 text-faint">
          <Search className="size-4 shrink-0" aria-hidden="true" />
          <input
            id={id}
            type="search"
            value={query}
            placeholder="Search models"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-base text-ink !outline-none"
          />
        </div>
        {tabs}

        <div key={typed || String(archived)} className="max-h-56 overflow-auto">
          <div className={columns ? "min-w-105" : ""}>
            {columns ? (
              <div
                className={`${COLUMNS} sticky top-0 border-t border-line bg-soft py-1.5 text-label text-faint`}
                aria-hidden="true"
              >
                <span>Name</span>
                <span className="text-right">Context</span>
                <span className="text-right">In, per 1M</span>
                <span className="text-right">Out, per 1M</span>
              </div>
            ) : null}
            <div role="group" aria-label="Models">
              {placeholder !== undefined && !typed ? textRow("", "None") : null}
              {!rows.length && !typed && live !== undefined && (
                <p className="border-t border-line p-3 text-mute">{archived ? "No archived models." : "No recent models."}</p>
              )}
              {rows.map((model) => {
                const selected = model.id === value;
                return (
                  <button
                    key={model.id}
                    type="button"
                    title={model.id}
                    aria-pressed={selected}
                    onClick={() => choose(model.id)}
                    className={`${columns ? COLUMNS : "flex w-full px-3.5 text-left"} border-t border-line py-2 tabular-nums ${
                      selected ? "bg-tint text-accent-ink" : "text-mute hover:bg-fill"
                    }`}
                  >
                    <span className={`flex min-w-0 flex-wrap items-center gap-x-2 font-semibold ${selected ? "" : "text-ink"}`}>
                      {selected ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
                      <span className="min-w-0 break-words">{model.name ?? model.id}</span>

                      {model.tools === false ? (
                        <Chip>
                          <Ban aria-hidden="true" />
                          no tools
                        </Chip>
                      ) : null}
                    </span>
                    {columns ? (
                      <>
                        <span className="text-right">{model.contextLength ? contextSize.format(model.contextLength) : ""}</span>
                        <span className="text-right">{price(model.inputPrice)}</span>
                        <span className="text-right">{price(model.outputPrice)}</span>
                      </>
                    ) : null}
                  </button>
                );
              })}
              {custom ? textRow(custom, `Use “${custom}”`) : null}
            </div>
          </div>
        </div>
      </div>
      <p className="mx-1 mt-1.5 text-small text-mute">
        {value && !rows.some((row) => row.id === value) && (
          <span className="block font-bold text-ink">Selected model · {value}</span>
        )}
        {chosen?.tools === false ? (
          <span className="font-semibold text-bad-ink">Agents cannot run on this model: it cannot use tools. </span>
        ) : null}
        {live === undefined && "Loading models…"}
      </p>
    </div>
  );
}

/** Rows to pick a model from. Put it in an element with `moveBetweenRows` for the arrow keys. */
export function ModelList({
  choices,
  query,
  selected,
  onSelect,
  disabled,
}: {
  choices: readonly ModelChoice[];
  query: string;
  selected: string;
  onSelect: (value: string) => void;
  disabled?: boolean;
}) {
  const { visible: matches, tabs, archived } = useSections(searchModels(choices, query), query);
  return (
    <div role="group" aria-label="Models" className="flex max-h-56 flex-col overflow-y-auto">
      {tabs}
      {selected && !matches.some((m) => m.value === selected) && (
        <p className="px-3 text-small text-mute">
          Selected model · {choices.find((m) => m.value === selected)?.label ?? selected}
        </p>
      )}
      {matches.map(({ value, label, detail }) => (
        <button
          key={value}
          type="button"
          disabled={disabled}
          aria-pressed={value === selected}
          onClick={() => onSelect(value)}
          className={`flex items-center gap-2 rounded-[14px] px-3 py-1.5 text-left text-sub disabled:opacity-60 ${
            value === selected ? listItemSelected : listItemIdle
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{label}</span>
            {detail ? <span className="block text-label text-mute">{detail}</span> : null}
          </span>
          {value === selected ? <Check className="size-4 shrink-0" /> : null}
        </button>
      ))}
      {matches.length === 0 && (
        <p className="px-3 py-1.5 text-small text-mute">{!query && !archived ? "No recent models." : "No matches."}</p>
      )}
    </div>
  );
}

/** Up and Down go through the search box and the rows below it. */
export function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("input, [role=group] button")];
  const next = stops[stops.indexOf(document.activeElement as HTMLElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/** Ask each provider for its models. Nothing is asked without an organization. */
type Listing = { models: LiveModels; needsConnection?: boolean };
export function useProviderModels(orgId: string | undefined, providers: readonly string[]): Record<string, Listing> {
  const [state, setState] = useState<{ orgId?: string; entries: Record<string, Listing> }>({ entries: {} });
  const names = [...new Set(providers.map(normalizeProviderKey).filter(Boolean))].join(",");

  useEffect(() => {
    if (!orgId || !names) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      if (document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      for (const name of names.split(",")) {
        const settle = (models: Listing) => {
          if (!signal.aborted)
            setState((current) => ({ orgId, entries: { ...(current.orgId === orgId ? current.entries : {}), [name]: models } }));
        };
        clientFetchJson<DiscoverModelsResponse>(
          `/api/settings/providers/${encodeURIComponent(name)}/models?organizationId=${encodeURIComponent(orgId)}`,
          { signal, cache: "no-store" },
          "Unable to read the provider's model list.",
        ).then(
          (body) => settle(body),
          (error: unknown) => settle({ models: error instanceof Error ? error.message : "Unavailable" }),
        );
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 300_000);
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [orgId, names]);

  return state.orgId === orgId ? state.entries : {};
}
