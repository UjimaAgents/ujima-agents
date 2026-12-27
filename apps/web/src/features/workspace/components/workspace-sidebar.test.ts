import { expect, it } from "vitest";
import { customRole, lastMessageLine } from "./workspace-sidebar";

it("gives a custom role the project folder, as preset roles have", () => {
  expect(customRole("Research Lead", "Look things up.").workspaceScopes).toEqual(["."]);
});

it("shows the last message as one line of plain text", () => {
  expect(lastMessageLine({ senderId: "ana", text: "## Done\n\n**Two** [files](a.md) in `src/my_app`" }, "me")).toBe("Done Two files in src/my_app");
  expect(lastMessageLine({ senderId: "me", text: "thanks" }, "me")).toBe("You: thanks");
  expect(lastMessageLine(undefined, "me")).toBe("Idle");
});
