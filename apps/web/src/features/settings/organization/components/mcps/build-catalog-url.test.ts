import { describe, expect, it } from "vitest";
import { buildCatalogUrl } from "./build-catalog-url";

// The backend filters MCP attachments and per-tool grants by role, so a URL
// without `role` shows access that the agent's run does not have.

describe("buildCatalogUrl", () => {
  it("always asks for what a worker can use, with or without an agent", () => {
    expect(buildCatalogUrl({ orgId: "org-1" })).toBe(
      "/api/settings/mcps/catalog?organizationId=org-1&role=worker",
    );
    expect(buildCatalogUrl({ orgId: "org-1", agentId: "agent-x" })).toBe(
      "/api/settings/mcps/catalog?organizationId=org-1&agentId=agent-x&role=worker",
    );
  });
});
