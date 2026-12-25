import { useEffect, useState, type KeyboardEvent } from "react";
import { Ban, Check, Search } from "lucide-react";
import type { DiscoverModelsResponse } from "@ujima/api-schema";
import { defaultModelForProvider, type DiscoveredModel } from "@ujima/shared/browser";
import { Select } from "@/components/ui/select";
import { FieldShell } from "@/components/ui/form-fields";
import { Chip } from "@/components/ui/parts";
import { PROVIDER_OPTIONS, normalizeProviderKey } from "@/features/providers/catalog";
import {
  modelChoice,
  modelsForProvider,
  searchModels,
  type ModelChoice,
} from "@/features/providers/model-choices";
import { clientFetchJson } from "@/lib/client-api";
import { listItemIdle, listItemSelected } from "@/lib/list-item-styles";

const MAX_ROWS = 50;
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
  const live = useProviderModels(orgId, [provider]);

  return (
    <div className="flex flex-col gap-4">
      <FieldShell label="Provider" htmlFor={providerId}>
        <Select
          id={providerId}
          value={provider}
          onChange={(event) => {
            onProviderChange(event.target.value);
            onModelChange(defaultModelForProvider(event.target.value));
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
          live={orgId ? live[normalizeProviderKey(provider)] : []}
        />
      </FieldShell>
    </div>
  );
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
  const models = modelsForProvider(provider, typeof live === "string" ? undefined : live);
  const chosen = models.find((model) => model.id === value);
  const found = new Set(searchModels(models.map(modelChoice), query).map((choice) => choice.value));
  const matches = models.filter((model) => found.has(model.id));
  // The chosen model leads the list, also when the provider does not list it.
  const rows: DiscoveredModel[] =
    !query && value ? [chosen ?? { id: value }, ...matches.filter((model) => model.id !== value)] : matches;
  const typed = query.trim();
  const custom = typed && !models.some((model) => model.id === typed) ? typed : "";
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
          const first = typed && (matches[0]?.id ?? custom);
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
            placeholder={models.length > 0 ? `Search ${models.length} models` : "Type a model id"}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-base text-ink !outline-none"
          />
        </div>
        <div className="max-h-56 overflow-auto">
          <div className={columns ? "min-w-105" : ""}>
            {columns ? (
              <div className={`${COLUMNS} sticky top-0 border-t border-line bg-soft py-1.5 text-label text-faint`} aria-hidden="true">
                <span>Name</span>
                <span className="text-right">Context</span>
                <span className="text-right">In, per 1M</span>
                <span className="text-right">Out, per 1M</span>
              </div>
            ) : null}
            <div role="group" aria-label="Models">
              {placeholder !== undefined && !typed ? textRow("", "None") : null}
              {rows.slice(0, MAX_ROWS).map((model) => {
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
          {matches.length > MAX_ROWS ? (
            <p className="border-t border-line px-3.5 py-2 text-mute">{matches.length - MAX_ROWS} more. Type to narrow the list.</p>
          ) : null}
        </div>
      </div>
      <p className="mx-1 mt-1.5 text-small text-mute">
        {chosen?.tools === false ? (
          <span className="font-semibold text-bad-ink">Agents cannot run on this model: it cannot use tools. </span>
        ) : null}
        {listStatus(live)}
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
  const matches = searchModels(choices, query);
  return (
    <div role="group" aria-label="Models" className="flex max-h-56 flex-col overflow-y-auto">
      {matches.slice(0, MAX_ROWS).map(({ value, label, detail }) => (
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
      {matches.length === 0 || matches.length > MAX_ROWS ? (
        <p className="px-3 py-1.5 text-small text-mute">
          {matches.length === 0 ? "No model matches." : `${matches.length - MAX_ROWS} more. Type to narrow the list.`}
        </p>
      ) : null}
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
export function useProviderModels(orgId: string | undefined, providers: readonly string[]): Record<string, LiveModels> {
  const [live, setLive] = useState<Record<string, LiveModels>>({});
  const names = providers.map(normalizeProviderKey).filter(Boolean).join(",");

  useEffect(() => {
    if (!orgId || !names) return;
    const controller = new AbortController();
    for (const name of names.split(",")) {
      const settle = (models: LiveModels) => {
        if (!controller.signal.aborted) setLive((current) => ({ ...current, [name]: models }));
      };
      clientFetchJson<DiscoverModelsResponse>(
        `/api/settings/providers/${encodeURIComponent(name)}/models?organizationId=${encodeURIComponent(orgId)}`,
        { signal: controller.signal, cache: "no-store" },
        "Unable to read the provider's model list.",
      ).then(
        (body) => settle(body.models),
        (error: unknown) => settle(error instanceof Error ? error.message : "Unable to read the provider's model list."),
      );
    }
    return () => controller.abort();
  }, [orgId, names]);

  return live;
}

function listStatus(live: LiveModels): string {
  if (live === undefined) return "Reading the provider's model list…";
  if (typeof live === "string") return `Built-in list. ${live}`;
  return live.length > 0 ? `${live.length} models from the provider.` : "";
}
