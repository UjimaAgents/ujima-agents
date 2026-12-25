import type { TeamSettingsResponse } from "@ujima/api-schema";
import { clientFetchJson } from "@/lib/client-api";

type TeamRole = TeamSettingsResponse["roles"][number];

/** Team settings as page data: roles come without instructions (about 13 KB each). */
export type TeamSettingsSummary = Omit<TeamSettingsResponse, "roles"> & {
  roles: (Omit<TeamRole, "instructions"> & { instructions?: string })[];
};

const LOAD_ERROR = "Unable to load the role instructions. Try again.";

/** Pages receive role presets without instructions, so load one preset's when it is used. */
export async function loadPresetInstructions(presetName: string): Promise<string> {
  const preset = await clientFetchJson<{ instructions?: string } | null>(
    `/api/roles/presets/${encodeURIComponent(presetName)}`,
    {},
    LOAD_ERROR,
  );
  // Never save an agent with blank instructions because a load went wrong.
  if (!preset?.instructions?.trim()) throw new Error(LOAD_ERROR);
  return preset.instructions;
}

/** Instructions of an existing agent's role: the organization's own copy, else the preset. */
export async function loadRoleInstructions(input: {
  organizationId: string;
  roleName: string;
  presetNames: string[];
}): Promise<string> {
  const team = await clientFetchJson<TeamSettingsResponse>(
    `/api/settings/team?organizationId=${encodeURIComponent(input.organizationId)}`,
    {},
    LOAD_ERROR,
  );
  const role = team.roles.find((item) => item.name === input.roleName);
  if (role) return role.instructions;
  return input.presetNames.includes(input.roleName) ? loadPresetInstructions(input.roleName) : "";
}
