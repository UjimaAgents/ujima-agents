import { describe, expect, it } from "vitest";
import { isInactiveAttachment } from "./agent-attachments";

describe("isInactiveAttachment", () => {
  it("flags only attachments that no worker can use", () => {
    expect(isInactiveAttachment("supervisor")).toBe(true);
    expect(isInactiveAttachment("supervisor", true)).toBe(false);
    expect(isInactiveAttachment("worker")).toBe(false);
    expect(isInactiveAttachment("both")).toBe(false);
  });
});
