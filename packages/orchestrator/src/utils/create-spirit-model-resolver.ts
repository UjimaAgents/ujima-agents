import type { LanguageModel } from 'ai';
import { backgroundModelFor } from '@ujima/shared';
import type { ApiRepository } from '../services/repository-reader.js';
import type { ModelResolver } from '../services/spirit-types.js';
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
  return ({ organizationId, memberId, role, reasoningEffort, background, fallback }) => {
    const team = requireTeam(teamStore, organizationId);
    const member = repo.getMember(organizationId, memberId);
    if (!member) {
      throw new Error(`Member not found: ${memberId}`);
    }
    return resolveSpiritModel({
      organizationId,
      memberId,
      role,
      member: fallback ? { ...member, llm: fallback.provider, model: fallback.model } : member,
      team,
      getProviderCredential: (orgId, key) => repo.getProviderCredential(orgId, key),
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: (teamRole, provider, spiritRole, memberModel) => {
        const main = defaultResolveModelId(teamRole, provider, spiritRole, memberModel);
        return background && main ? backgroundModelFor(provider, main) : main;
      },
      listConfiguredProviders: () => fallback ? {} : repo.listProviderCredentials(organizationId),
      listProviderModelsInUse: makeProviderModelsInUseLookup(repo, organizationId),
      reasoningEffort,
    });
  };
}

/** Run a background job on the cheap model, then on the agent's own model if that fails. */
export async function runOnBackgroundModel<T>(
  resolve: (background: boolean) => LanguageModel | Promise<LanguageModel>,
  run: (model: LanguageModel) => Promise<T>,
  abortSignal?: AbortSignal,
): Promise<T> {
  const cheap = await resolve(true);
  try {
    return await run(cheap);
  } catch (error) {
    const main = await resolve(false);
    if (abortSignal?.aborted || modelIdOf(main) === modelIdOf(cheap)) throw error;
    console.warn(
      `[model-resolver] background job failed on "${modelIdOf(cheap)}"; retrying on "${modelIdOf(main)}".`,
      error instanceof Error ? error.message : error,
    );
    return run(main);
  }
}

function modelIdOf(model: LanguageModel): string {
  return typeof model === 'string' ? model : model.modelId;
}
