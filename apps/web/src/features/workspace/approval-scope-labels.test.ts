import { describe, expect, it } from "vitest";
import { approvalOptionLabels, isPersistentGrant, scopedLabelText } from "./approval-scope-labels";

function texts(data: Parameters<typeof approvalOptionLabels>[0]) {
  const labels = approvalOptionLabels(data);
  return {
    allow_once: scopedLabelText(labels.allow_once),
    allow_always: scopedLabelText(labels.allow_always),
    allow_family: scopedLabelText(labels.allow_family),
    reject: scopedLabelText(labels.reject),
  };
}

describe("approvalOptionLabels", () => {
  it("names the exact shell command and the program family", () => {
    expect(
      texts({ shellScope: { cwd: "/Users/me/projects/ujima/", command: "git", args: ["commit", "-m", "wip"] } }),
    ).toEqual({
      allow_once: "Allow once",
      allow_always: "Always allow `git commit -m wip` in ujima",
      allow_family: "Always allow all `git` commands in ujima",
      reject: "Reject",
    });
  });

  it("names the file for filesystem grants", () => {
    expect(texts({ filesystemScope: { action: "write", resourcePath: "/repo/src/app.ts" } })).toMatchObject({
      allow_always: "Always allow this exact edit to `app.ts`",
      allow_family: "Always allow any edit to `app.ts`",
    });
    expect(texts({ filesystemScope: { action: "read", resourcePath: "/repo/README.md" } }).allow_family).toBe(
      "Always allow reading `README.md`",
    );
  });

  it("describes the connector family grant as run-scoped", () => {
    expect(
      texts({
        connectorScope: { serverId: "s", serverDisplayName: "GitHub", toolName: "create_issue", argsPreview: "" },
      }),
    ).toMatchObject({
      allow_always: "Always allow `create_issue` with these arguments",
      allow_family: "Allow `create_issue` for the rest of this run",
    });
  });

  it("clips very long commands", () => {
    const label = approvalOptionLabels({ shellScope: { cwd: "/r", command: "echo", args: ["x".repeat(200)] } });
    expect(label.allow_always.code?.length).toBeLessThanOrEqual(48);
    expect(label.allow_always.code?.endsWith("…")).toBe(true);
  });
});

describe("isPersistentGrant", () => {
  it("treats connector family grants as session-only", () => {
    const connector = { connectorScope: { serverId: "s", serverDisplayName: "G", toolName: "t", argsPreview: "" } };
    expect(isPersistentGrant("allow_family", connector)).toBe(false);
    expect(isPersistentGrant("allow_always", connector)).toBe(true);
    expect(isPersistentGrant("allow_family", {})).toBe(true);
    expect(isPersistentGrant("allow_once", {})).toBe(false);
  });
});
