import { describe, expect, it } from "vitest";
import { modelTitle, pricePerThousandMessages } from "./decision-model";

describe("decision models in plain words", () => {
  it.each([
    [{ id: "~typesafe/jev-latest", name: "TypeSafe: Jev Latest" }, { maker: "TypeSafe", title: "Jev" }],
    [{ id: "a/b:free", name: "Perplexity: Decider (free)" }, { maker: "Perplexity", title: "Decider" }],
    [{ id: "lab/plain" }, { maker: "", title: "lab/plain" }],
  ])("names %o", (model, title) => expect(modelTitle(model)).toEqual(title));

  it.each([
    [0.021, "3 cents"],
    [0, "Free"],
    [0.001, "1 cent"],
    [2, "$3.00"],
    [undefined, ""],
  ])("turns $%s for a million tokens into a price for 1,000 messages", (inputPrice, price) =>
    expect(pricePerThousandMessages({ inputPrice })).toBe(price),
  );
});
