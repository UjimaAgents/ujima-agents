import type { PolicyResult } from './policy.js';
import type { ApiRepository } from './repository-reader.js';
import type { ApprovedRunScopeTracker } from '../utils/approved-run-scopes.js';
import { shellCommandScopes } from './shell-scope.js';
import type { ToolInvocationInput } from './tool-service.js';

export function isToolApprovalSatisfied(input: {
  policy: PolicyResult;
  organizationId: string;
  runId: string;
  approvalScope: string;
  approvedRunScopes: ApprovedRunScopeTracker;
  repo: ApiRepository;
  invocation: ToolInvocationInput;
}): boolean {
  if (!input.policy.requiresApproval) return true;
  // What still needs a yes here has no grant that counts, see `prepareComputerCall`.
  if (input.invocation.toolId === 'computer') {
    return input.approvedRunScopes.consumeScope(input.organizationId, input.runId, input.approvalScope);
  }
  if (
    input.approvedRunScopes.consumeApprovedRun(
      input.organizationId,
      input.runId,
      input.approvalScope,
    )
  ) {
    return true;
  }
  const isGranted = (scope: { approvalScope: string; familyOnly?: boolean }) =>
    input.repo.hasApprovalGrant({
      organizationId: input.invocation.organizationId,
      runId: input.runId,
      resourceType: input.invocation.resourceType,
      action: input.invocation.action,
      ...scope,
    });
  if (isGranted({ approvalScope: input.approvalScope })) return true;
  if (input.invocation.toolId !== 'shell') return false;
  const commands = shellCommandScopes(input.invocation);
  return commands.length > 0 && commands.every(isGranted);
}
