// Build the catalog endpoint URL. Extracted from useMcpCatalog so the
// query-string contract is testable without React infrastructure.
//
// `role` is load-bearing: agents always run as workers, and without it the
// backend also counts attachments and grants stored for the old supervisor
// scope, so the page would show access that the agent does not have.
export function buildCatalogUrl(input: { orgId: string; agentId?: string }): string {
  const qs = new URLSearchParams({ organizationId: input.orgId });
  if (input.agentId) qs.set("agentId", input.agentId);
  qs.set("role", "worker");
  return `/api/settings/mcps/catalog?${qs.toString()}`;
}
