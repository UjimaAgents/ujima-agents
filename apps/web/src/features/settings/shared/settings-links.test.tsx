import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PAGES } from "./settings-pages";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { withSettingsLinks } from "./settings-links";

it("uses real settings pages and views in source messages", () => {
  const root = resolve(__dirname, "../../../../../..");
  const places = new Set(PAGES.flatMap(page => [page.label, ...page.views.map(view => `${page.label} → ${view.label}`)]));
  const invalid: string[] = [];
  for (const group of ["apps", "packages"]) {
    for (const project of readdirSync(join(root, group))) {
      const src = join(root, group, project, "src");
      if (!existsSync(src)) continue;
      for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
        if (!/\.tsx?$/.test(file)) continue;
        const source = readFileSync(join(src, file), "utf8");
        for (const [, place] of source.matchAll(/Settings → ([\w-]+(?: → [\w-]+(?: [a-z]+)?)?)/g)) {
          if (!places.has(place)) invalid.push(`${project}/${file}: ${place}`);
        }
      }
    }
  }
  expect(invalid).toEqual([]);
});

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
