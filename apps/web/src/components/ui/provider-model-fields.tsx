import { useEffect, useState, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import type { DiscoverModelsResponse } from "@ujima/api-schema";
import { defaultModelForProvider, type DiscoveredModel } from "@ujima/shared/browser";
import { Select } from "@/components/ui/select";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { PROVIDER_OPTIONS, normalizeProviderKey } from "@/features/providers/catalog";
import {
  describeModel,
  modelChoice,
  modelsForProvider,
  searchModels,
  type ModelChoice,
} from "@/features/providers/model-choices";
import { clientFetchJson } from "@/lib/client-api";
import { listItemIdle, listItemSelected } from "@/lib/list-item-styles";

const MAX_ROWS = 50;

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
    <div className="grid gap-4 md:grid-cols-2">
      <FieldShell label="LLM provider" htmlFor={providerId}>
        <Select
          id={providerId}
          value={provider}
          onChange={(event) => {
            onProviderChange(event.target.value);
            onModelChange(defaultModelForProvider(event.target.value));
          }}
          className="w-full"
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

/** A model id: search the list, or type an id that is not on it. */
export function ModelField({
  id,
  provider,
  value,
  onChange,
  live,
  placeholder = "Search or type a model id",
}: {
  id: string;
  provider: string;
  value: string;
  onChange: (model: string) => void;
  live: LiveModels;
  placeholder?: string;
}) {
  /** Null while the list is closed. */
  const [query, setQuery] = useState<string | null>(null);
  const models = modelsForProvider(provider, typeof live === "string" ? undefined : live);
  const chosen = models.find((model) => model.id === value);

  return (
    <div
      onKeyDown={moveBetweenRows}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setQuery(null);
      }}
    >
      <TextInput
        id={id}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        aria-expanded={query !== null}
        onFocus={() => setQuery("")}
        onChange={(event) => {
          onChange(event.target.value);
          setQuery(event.target.value);
        }}
      />
      {query !== null ? (
        <ModelList
          choices={models.map(modelChoice)}
          query={query}
          selected={value}
          onSelect={(model) => {
            onChange(model);
            document.getElementById(id)?.focus();
            setQuery(null);
          }}
        />
      ) : null}
      <p className="mt-2 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
        {chosen?.tools === false ? (
          <span className="text-amber-700 dark:text-amber-400">Agents cannot run on this model: it cannot use tools. </span>
        ) : null}
        {(chosen && describeModel(chosen)) || listStatus(live)}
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
    <div role="group" aria-label="Models" className="mt-1 flex max-h-56 flex-col overflow-y-auto">
      {matches.slice(0, MAX_ROWS).map(({ value, label, detail }) => (
        <button
          key={value}
          type="button"
          disabled={disabled}
          aria-pressed={value === selected}
          onClick={() => onSelect(value)}
          className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition disabled:opacity-60 ${
            value === selected ? listItemSelected : listItemIdle
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{label}</span>
            {detail ? <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">{detail}</span> : null}
          </span>
          {value === selected ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
        </button>
      ))}
      {matches.length === 0 || matches.length > MAX_ROWS ? (
        <p className="px-2 py-1.5 text-xs text-zinc-500 dark:text-zinc-400">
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
