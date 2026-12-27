import { describe, expect, it } from "vitest";
import { fetchedKind } from "./attachment-preview";

describe("fetchedKind", () => {
  it("shows PDFs and text in the app, and nothing that it cannot show", () => {
    expect(fetchedKind("application/pdf")).toBe("pdf");
    for (const type of ["text/markdown", "text/html; charset=utf-8", "application/json", "application/ld+json"]) expect(fetchedKind(type)).toBe("text");
    for (const type of ["application/zip", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]) expect(fetchedKind(type)).toBeNull();
  });
});
