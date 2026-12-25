import { getModelOptionsForProvider, type DiscoveredModel } from "@ujima/shared/browser";

export interface ModelChoice {
  value: string;
  label: string;
  detail: string;
}

/** The provider's own list, or the built-in one while there is none. Suggested models first, unusable ones last. */
export function modelsForProvider(provider: string, live?: readonly DiscoveredModel[]): DiscoveredModel[] {
  const suggested = getModelOptionsForProvider(provider);
  if (!live?.length) {
    return suggested.map(({ value, label }) => ({ id: value, name: label === value ? undefined : label }));
  }
  const suggestedIds = new Set(suggested.map((option) => option.value));
  const rank = (model: DiscoveredModel) => (model.tools === false ? 2 : suggestedIds.has(model.id) ? 0 : 1);
  return [...live].sort((a, b) => rank(a) - rank(b));
}

export function modelChoice(model: DiscoveredModel): ModelChoice {
  return { value: model.id, label: model.id, detail: [model.name, describeModel(model)].filter(Boolean).join(" · ") };
}

/** Context size, price and missing tool support, as far as the provider gives them. */
export function describeModel({ contextLength, inputPrice, outputPrice, tools }: DiscoveredModel): string {
  const parts: string[] = [];
  if (contextLength) parts.push(`${compactNumber.format(contextLength)} context`);
  if (inputPrice !== undefined && outputPrice !== undefined) {
    parts.push(
      inputPrice + outputPrice === 0
        ? "free"
        : `$${roundPrice(inputPrice)} in, $${roundPrice(outputPrice)} out per 1M tokens`,
    );
  }
  if (tools === false) parts.push("cannot use tools");
  return parts.join(" · ");
}

/** Choices that contain every word of the query, in any order. */
export function searchModels(choices: readonly ModelChoice[], query: string): ModelChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return choices.filter(({ label, detail }) => {
    const text = `${label} ${detail}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const roundPrice = (price: number) => Number(price.toPrecision(3));
