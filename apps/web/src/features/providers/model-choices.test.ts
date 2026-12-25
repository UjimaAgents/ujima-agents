import { describe, expect, it } from "vitest";
import { describeModel, modelChoice, modelsForProvider, searchModels } from "./model-choices";

const live = [
  { id: "z/no-tools", tools: false },
  { id: "tencent/hy4.1-flash", name: "Tencent: Hy4.1 flash", contextLength: 1_048_576, inputPrice: 0.035, outputPrice: 0.1405, tools: true },
  { id: "openai/gpt-5.4", contextLength: 202_752, inputPrice: 0, outputPrice: 0, tools: true },
];

describe("model choices", () => {
  it("lists suggested models first and models without tools last", () => {
    expect(modelsForProvider("openrouter", live).map(({ id }) => id)).toEqual([
      "openai/gpt-5.4",
      "tencent/hy4.1-flash",
      "z/no-tools",
    ]);
  });

  it("falls back to the built-in list", () => {
    expect(modelsForProvider("openrouter", []).length).toBeGreaterThan(5);
  });

  it("describes context, price and missing tools, and leaves out what is unknown", () => {
    expect(live.map(describeModel)).toEqual([
      "cannot use tools",
      "1M context · $0.035 in, $0.141 out per 1M tokens",
      "202.8K context · free",
    ]);
    expect(describeModel({ id: "x" })).toBe("");
  });

  it("finds a model by words from its id or name, in any order", () => {
    const find = (query: string) => searchModels(live.map(modelChoice), query).map(({ value }) => value);
    expect(find("flash tencent")).toEqual(["tencent/hy4.1-flash"]);
    expect(find("GPT")).toEqual(["openai/gpt-5.4"]);
    expect(find("")).toHaveLength(3);
    expect(find("gpt flash")).toEqual([]);
  });
});
