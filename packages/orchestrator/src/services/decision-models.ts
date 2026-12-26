import type { AgentTeamHandle, Decider } from '@ujima/framework';
import { backgroundModelFor, getModelOptionsForProvider, isRouterKind, type DiscoveredModel } from '@ujima/shared';
import { makeProviderModelsInUseLookup, providerConfigOf } from '../utils/to-model-messages.js';
import { cheapestModel, publicModels } from './model-releases.js';
import { publicRouterModels } from './provider-probe.js';
import type { ApiRepository } from './repository-reader.js';
import { listProviderStatuses } from './team.js';

/** Providers with an address for yes or no decisions, and the model to use there until the person chooses one. */
export const DECISION_SERVICES: Partial<Record<string, { url: string; model: string }>> = {
  // OpenAI has its own format and one model for it. Its other models only chat.
  openai: { url: 'https://api.openai.com/v1/decisions', model: 'gpt-6-luna' },
  openrouter: { url: 'https://openrouter.ai/api/v1/decisions', model: '~typesafe/jev-latest' },
  // Vercel's /v1/decisions takes another format. This address takes the same one as the others.
  vercel: { url: 'https://ai-gateway.vercel.sh/typesafe/v1/systemone', model: 'typesafe-ai/jev' },
  requesty: { url: 'https://router.requesty.ai/v1/decisions', model: 'typesafe/jev-1.16.0' },
  kilo: { url: 'https://ai-gateway.kilo.ai/api/v1/systemone', model: 'typesafe/jev-1.16' },
  edenai: { url: 'https://api.edenai.run/v3/alpha/decisions', model: 'jev-latest' },
};

/** Models with these words cannot chat, and the lists of some providers do not say so. */
const CANNOT_CHAT = /embed|image|audio|tts|speech|voice|realtime|live|transcri|whisper|moderation|rerank|ocr|dall-e|sora|veo/i;
const SMALL = /\b(mini|nano|haiku|flash|lite|small|ministral|air|fast|luna|ember)\b/i;

/** The model for decisions at a provider: made for them, or else its cheapest one. */
const bestModel = async (kind: string) => DECISION_SERVICES[kind]?.model ?? (await cheapestModel(kind));

/** Its chat models, or the ones that Ujima knows when it lists none. */
async function chatModels(kind: string, list: () => Promise<DiscoveredModel[]>): Promise<DiscoveredModel[]> {
  const chat = await list();
  return chat.length ? chat : getModelOptionsForProvider(kind).map(({ value, label }) => ({ id: value, name: label }));
}

/** The models of a provider that can decide, the best choice first. `listChat` gets its chat models, which can take long. */
export async function decisionModels(
  kind: string,
  listChat: () => Promise<DiscoveredModel[]>,
  baseUrl?: string,
): Promise<DiscoveredModel[]> {
  const best = await bestModel(kind);
  // Where a service has models made for decisions, its chat models cannot decide.
  const listed =
    best && !baseUrl && isRouterKind(kind) && DECISION_SERVICES[kind]
      ? await publicRouterModels(kind, 'decisions').then((models) => (models.length ? models : [{ id: best }]))
      : await chatModels(kind, listChat);
  const rank = ({ id }: DiscoveredModel) => (id === best ? 0 : SMALL.test(id) ? 1 : 2);
  return listed
    .filter(({ id }) => !CANNOT_CHAT.test(id))
    .sort((a, b) => rank(a) - rank(b) || (b.releasedAt ?? '').localeCompare(a.releasedAt ?? ''));
}

/** The same for a provider that is not saved yet. Nobody but a local server itself knows its models. */
export const publicDecisionModels = async (kind: string) =>
  kind === 'ollama' ? [] : decisionModels(kind, () => publicModels(kind));

const SLOW_START: string[] = ['openai-codex', 'anthropic-claude-code', 'ollama'];

type Store = Pick<ApiRepository, 'listMembers' | 'listProviderCredentials'>;

const connectedProviders = (repo: Pick<ApiRepository, 'listProviderCredentials'>, team: AgentTeamHandle, organizationId: string) =>
  listProviderStatuses(team, repo.listProviderCredentials(organizationId)).filter(({ hasKey }) => hasKey);

/**
 * Who decides until a person chooses: a model made for decisions if a connected provider has one, else the
 * cheapest model. Those that start slowly come last: a subscription, then a model on this computer.
 */
export async function automaticDecider(repo: Store, team: AgentTeamHandle, organizationId: string): Promise<Decider | undefined> {
  const inUse = makeProviderModelsInUseLookup(repo, organizationId);
  // An agent without a model of its own uses the one of its role.
  const roles = repo.listMembers(organizationId).map(({ roleName }) => team.getRole(roleName));
  const providers = connectedProviders(repo, team, organizationId)
    .flatMap(({ name }) => {
      const config = providerConfigOf(team, name);
      if (!config) return [];
      const madeForIt = !config.baseUrl && DECISION_SERVICES[config.kind];
      return [{ name, config, rank: madeForIt ? -1 : SLOW_START.indexOf(config.kind) + 1 }];
    })
    .sort((a, b) => a.rank - b.rank);
  for (const { name, config } of providers) {
    const used = inUse(name)[0] ?? roles.find((role) => role?.provider === name)?.model ?? config.defaultModel;
    // Nobody knows the models on this computer or behind another address, except those that an agent uses.
    const known = config.kind !== 'ollama' && !config.baseUrl;
    const best = known ? await bestModel(config.kind) : undefined;
    const model = best ?? (used && backgroundModelFor(config, used));
    if (model) return { provider: name, model };
  }
  return undefined;
}

/** The choice of the person, or the automatic one while there is none or its provider is gone. */
export async function currentDecider(repo: Store, team: AgentTeamHandle, organizationId: string): Promise<Decider | undefined> {
  const { decider } = team.config.policies;
  const connected = decider && connectedProviders(repo, team, organizationId).some(({ name }) => name === decider.provider);
  return connected ? decider : automaticDecider(repo, team, organizationId);
}
