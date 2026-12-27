import { McpRegistryService } from './mcp-registry.js';
import { SettingsService } from './settings.js';
import { createTierCurationService, type TierCurationService } from './tier-curation.js';
import { GovernanceService } from './governance-service.js';
import type { ApiRepository } from './repository-reader.js';
import type { TeamStore } from './team-store.js';
import type { ApprovalService } from './approval.js';
import type { McpRuntimePool } from './mcp-runtime.js';

export interface AdminDomainInput {
  repo: ApiRepository;
  teamStore: TeamStore;
  approvals: ApprovalService;
  mcpPool?: McpRuntimePool;
}

export interface AdminDomainOutput {
  settings: SettingsService;
  mcpRegistry: McpRegistryService;
  tierCuration: TierCurationService;
  governance: GovernanceService;
}

export function createAdminDomain(input: AdminDomainInput): AdminDomainOutput {
  const settings = new SettingsService(input.repo, input.teamStore, input.approvals);
  const mcpRegistry = new McpRegistryService(input.repo, undefined, input.mcpPool);
  const tierCuration = createTierCurationService({ repo: input.repo });
  const governance = new GovernanceService(input.repo);

  return { settings, mcpRegistry, tierCuration, governance };
}
