import { marked } from "marked";
import { describe, expect, it, vi } from "vitest";
import { createStreamingMarkdownRenderer, renderMarkdown } from "./markdown";

const FINISHED = "First **paragraph**.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n";

describe("createStreamingMarkdownRenderer", () => {
  it("parses finished blocks once while two messages are written at the same time", () => {
    const parse = vi.spyOn(marked, "parse");
    const messages = ["one", "two"].map((name) => ({ name, render: createStreamingMarkdownRenderer() }));

    for (const word of ["a", "a b", "a b c"]) {
      for (const { name, render } of messages) render(`${name} ${FINISHED}${word}`, ["Ana"]);
    }

    const finishedBlocks = parse.mock.calls.filter(([source]) => source.includes("const b"));
    expect(finishedBlocks).toHaveLength(messages.length);
    parse.mockRestore();
  });

  it("gives the same result as a full render, also after the text or the names change", () => {
    const render = createStreamingMarkdownRenderer();
    const expectSame = (content: string, names: string[]) =>
      expect(render(content, names).replace(/\s+/g, "")).toBe(renderMarkdown(content, names).replace(/\s+/g, ""));

    expectSame("Hello", []);
    expectSame(`${FINISHED}ask @Ana`, []);
    expectSame(`${FINISHED}ask @Ana`, ["Ana"]);
    expectSame("Another message.\n\nWith @Ana.", ["Ana"]);
    expectSame(FINISHED, ["Ana"]);
  });
});
