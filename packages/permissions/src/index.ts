import { evaluatePolicy, toAuditValue } from '@ujima/shared';
import type { GovernancePolicy, ToolPolicyRule, ToolRiskClass } from '@ujima/shared';
import type { AuditLog } from '@ujima/context-store';

export type PermissionDenyCode =
  | 'blocked_tool'
  | 'not_allowed_tool'
  | 'destructive_pattern'
  | 'policy_deny'
  | 'requires_approval'
  | 'requires_input';

export type PermissionGate = 'approval' | 'input';

export type PermissionDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: string;
      code: PermissionDenyCode;
      gate?: PermissionGate;
      rule?: ToolPolicyRule;
    };

export interface PermissionCheckInput {
  agent: { id: string; permissions: { allowed_tools: string[]; blocked_tools: string[] } };
  mcp: { id: string };
  toolName: string;
  args: unknown;
  /** The tool only stores or sends its input, so command patterns in it are harmless text. */
  textOnly?: boolean;
  taskId: string;
  sessionId: string;
}

export interface PermissionMiddlewareDeps {
  audit?: AuditLog;
  governancePolicy?: () => GovernancePolicy | undefined;
  classificationLookup?: (mcpId: string, toolName: string) => ToolRiskClass | 'unknown' | undefined;
}

export interface PermissionMiddleware {
  check(input: PermissionCheckInput): Promise<PermissionDecision>;
}

const DESTRUCTIVE_PATTERNS = [
  // rm with both a recursive and a force flag, in any form, on an absolute path
  /\brm\s+(?=(?:-\S+\s+)*(?:-[a-z]*r|--recursive))(?=(?:-\S+\s+)*(?:-[a-z]*f|--force))(?:-\S+\s+)+["']?\//i,
  /\bDROP\s+(DATABASE|TABLE|SCHEMA)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  // git push with --force, -f alone or combined, or a +refspec
  /\bgit\b[^;&|\n]*\spush\b[^;&|\n]*\s(?:--force|-[a-z]*f|\+\S)/i,
  /:\(\)\s*\{\s*:\|:&\s*\}/,
];

/** Every string in the input joined with spaces, so a command split into an argument list still reads as one. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return Object.values(value).map(textOf).join(' ');
}

export function createPermissionMiddleware(deps: PermissionMiddlewareDeps = {}): PermissionMiddleware {
  function decide({ agent, mcp, toolName, args, textOnly }: PermissionCheckInput): PermissionDecision {
    const policy = deps.governancePolicy?.();
    const verdict =
      policy &&
      evaluatePolicy(policy, {
        agentId: agent.id,
        mcpId: mcp.id,
        toolName,
        classification: deps.classificationLookup?.(mcp.id, toolName),
      });
    if (verdict?.state === 'deny') {
      return {
        allowed: false,
        reason: verdict.reason ?? `Tool "${toolName}" denied by governance policy (${verdict.source})`,
        code: verdict.source === 'platform_deny' ? 'blocked_tool' : 'policy_deny',
        rule: verdict.rule,
      };
    }
    if (verdict?.state === 'require_approval') {
      return {
        allowed: false,
        reason: verdict.reason ?? `Tool "${toolName}" requires human approval before running`,
        code: 'requires_approval',
        gate: 'approval',
        rule: verdict.rule,
      };
    }
    if (verdict?.state === 'require_input') {
      return {
        allowed: false,
        reason:
          verdict.reason ?? `Tool "${toolName}" requires the user to confirm/edit arguments before running`,
        code: 'requires_input',
        gate: 'input',
        rule: verdict.rule,
      };
    }

    // Asked for even when the policy allows the tool.
    if (!textOnly && DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(textOf(args)))) {
      return {
        allowed: false,
        reason: 'Input matches a destructive pattern and requires explicit approval',
        code: 'destructive_pattern',
        gate: 'approval',
      };
    }
    // An explicit `allow` in the policy goes before the lists of the agent.
    if (verdict?.state === 'allow') return { allowed: true };

    const { allowed_tools: allowedTools, blocked_tools: blockedTools } = agent.permissions;
    if (blockedTools.includes(toolName)) {
      return {
        allowed: false,
        reason: `Tool "${toolName}" is blocked for agent "${agent.id}"`,
        code: 'blocked_tool',
      };
    }
    if (allowedTools.length > 0 && !allowedTools.includes(toolName)) {
      return {
        allowed: false,
        reason: `Tool "${toolName}" is not in agent allowed_tools for "${agent.id}"`,
        code: 'not_allowed_tool',
      };
    }
    return { allowed: true };
  }

  return {
    async check(input) {
      const decision = decide(input);
      await deps.audit?.write({
        event_id: `perm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        event_type: 'permission_check',
        agent_id: input.agent.id,
        task_id: input.taskId,
        session_id: input.sessionId,
        tool_name: input.toolName,
        tool_input: toAuditValue(input.args),
        allowed: decision.allowed,
        block_reason: decision.allowed ? undefined : `${decision.code}: ${decision.reason}`,
      });
      return decision;
    },
  };
}
