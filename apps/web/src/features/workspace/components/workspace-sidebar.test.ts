import { expect, it } from "vitest";
import { customRole } from "./workspace-sidebar";

it("gives a custom role the project folder, as preset roles have", () => {
  expect(customRole("Research Lead", "Look things up.").workspaceScopes).toEqual(["."]);
});
