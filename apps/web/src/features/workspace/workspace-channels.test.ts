import { describe, expect, it } from "vitest";
import { isWorkspaceEmpty } from "./workspace-channels";

describe("isWorkspaceEmpty", () => {
  it("is empty with no visible channels and no agents", () => {
    expect(isWorkspaceEmpty([], [])).toBe(true);
    expect(
      isWorkspaceEmpty(
        [
          { kind: "dm", archivedAt: undefined },
          { kind: "public", archivedAt: "2026-01-01T00:00:00.000Z" },
        ] as never,
        [{ kind: "human" }] as never,
      ),
    ).toBe(true);
  });

  it("is not empty once there is a channel or an agent", () => {
    expect(isWorkspaceEmpty([{ kind: "public", archivedAt: undefined }] as never, [])).toBe(false);
    expect(isWorkspaceEmpty([], [{ kind: "agent" }] as never)).toBe(false);
  });
});
