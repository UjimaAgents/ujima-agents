import type { LanguageModel } from 'ai';
import { isTransientProviderError } from '@ujima/llm';
import { backgroundModelFor } from '@ujima/shared';
import type { ApiRepository } from '../services/repository-reader.js';
import type { ModelResolver, ModelResolverInput } from '../services/spirit-types.js';
import type { TeamStore } from '../services/team-store.js';
import { requireTeam } from './require-team.js';
import {
  defaultResolveModelId,
  defaultResolveProviderName,
  makeProviderModelsInUseLookup,
  resolveSpiritModel,
} from './to-model-messages.js';

export function createSpiritModelResolver(
  teamStore: TeamStore,
  repo: ApiRepository,
): ModelResolver {
  return ({ organizationId, memberId, reasoningEffort, background, fallback }) => {
    const team = requireTeam(teamStore, organizationId);
    const member = repo.getMember(organizationId, memberId);
    if (!member) {
      throw new Error(`Member not found: ${memberId}`);
    }
    return resolveSpiritModel({
      organizationId,
      memberId,
      member: fallback ? { ...member, llm: fallback.provider, model: fallback.model } : member,
      team,
      getProviderCredential: (orgId, key) => repo.getProviderCredential(orgId, key),
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: (teamRole, provider, memberModel) => {
        const main = defaultResolveModelId(teamRole, provider, memberModel);
        return background && main ? backgroundModelFor(provider, main) : main;
      },
      listConfiguredProviders: () => fallback ? {} : repo.listProviderCredentials(organizationId),
      listProviderModelsInUse: makeProviderModelsInUseLookup(repo, organizationId),
      reasoningEffort,
    });
  };
}

/**
 * Run a job outside a reply, such as a summary or a review. With `background` it starts on the cheap
 * model of the same provider. The member's own model comes next, then the `fallback` when the
 * provider is down or limits requests.
 */
export async function runOnModels<T>(
  resolve: ModelResolver,
  { background, fallback, ...own }: ModelResolverInput,
  run: (model: LanguageModel) => Promise<T>,
  abortSignal?: AbortSignal,
): Promise<T> {
  const first = await resolve({ ...own, background });
  const failed = (model: LanguageModel, error: unknown) => {
    if (abortSignal?.aborted) throw error;
    console.warn(`[model-resolver] job failed on "${modelIdOf(model)}".`, error instanceof Error ? error.message : error);
    return error;
  };
  let failure: unknown;
  try {
    return await run(first);
  } catch (error) {
    failure = failed(first, error);
  }
  const main = background ? await resolve(own) : first;
  if (modelIdOf(main) !== modelIdOf(first)) {
    try {
      return await run(main);
    } catch (error) {
      failure = failed(main, error);
    }
  }
  if (!fallback || !isTransientProviderError(failure)) throw failure;
  return run(await resolve({ ...own, fallback }));
}

function modelIdOf(model: LanguageModel): string {
  return typeof model === 'string' ? model : model.modelId;
}
