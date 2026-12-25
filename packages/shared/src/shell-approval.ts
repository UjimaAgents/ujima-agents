import { z } from 'zod';

export const ShellApprovalModeSchema = z.enum([
  'always_review',
  'auto_review',
  'allow_all',
]);
export type ShellApprovalMode = z.infer<typeof ShellApprovalModeSchema>;

export const MemberShellApprovalModeSchema = z.enum([
  'inherit',
  'always_review',
  'auto_review',
  'allow_all',
]);
export type MemberShellApprovalMode = z.infer<typeof MemberShellApprovalModeSchema>;

export function shellApprovalModeFromLegacyRequireShell(
  requireApprovalForShell: boolean | undefined,
): ShellApprovalMode {
  if (requireApprovalForShell === false) return 'allow_all';
  return 'always_review';
}

export function normalizeOrgShellApprovalMode(policies: {
  shellApprovalMode?: ShellApprovalMode;
  requireApprovalForShell?: boolean;
}): ShellApprovalMode {
  if (policies.shellApprovalMode) return policies.shellApprovalMode;
  return shellApprovalModeFromLegacyRequireShell(policies.requireApprovalForShell);
}

export function resolveEffectiveShellApprovalMode(input: {
  orgMode: ShellApprovalMode;
  memberMode?: MemberShellApprovalMode;
  goalModeActive: boolean;
}): ShellApprovalMode {
  const mode =
    input.memberMode && input.memberMode !== 'inherit' ? input.memberMode : input.orgMode;
  // An agent can open a goal by itself, so a goal may tighten the setting but never loosen it.
  return input.goalModeActive && mode === 'allow_all' ? 'auto_review' : mode;
}
