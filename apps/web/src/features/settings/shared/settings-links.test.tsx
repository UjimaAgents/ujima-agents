import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { withSettingsLinks } from "./settings-links";

const hrefs = (text: string) =>
  [...renderToStaticMarkup(<>{withSettingsLinks(text)}</>).matchAll(/href="([^"]+)"/g)].map((match) => match[1]);

it("links every settings page that a message names", () => {
  expect(hrefs("No model provider is connected for PM. Add one in Settings → Providers.")).toEqual([
    "/settings/organization?tab=providers",
  ]);
  expect(hrefs("See Settings → Providers → Voice, or Settings → Tools.")).toEqual([
    "/settings/organization?tab=voice",
    "/settings/organization?tab=mcps",
  ]);
  expect(hrefs("The agent stopped before finishing.")).toEqual([]);
});
