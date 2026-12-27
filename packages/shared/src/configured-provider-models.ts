export function parseConfiguredProviderModelValue(
  value: string,
): { provider: string; model: string } | null {
  const separator = value.indexOf('::');
  if (separator <= 0) return null;
  const provider = value.slice(0, separator);
  const model = value.slice(separator + 2);
  if (!provider || !model) return null;
  return { provider, model };
}

export function configuredProviderModelValue(
  provider: string,
  model: string,
): string {
  return `${provider}::${model}`;
}

export function resolveMemberModelSelection(
  member: { llm?: string; model?: string },
): string {
  if (member.llm && member.model) {
    return configuredProviderModelValue(member.llm, member.model);
  }
  if (member.model) return member.model;
  return "";
}
