import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { matchDaemonRoute } from "./daemon-routes";

const SRC = join(__dirname, "..");
const API = join(SRC, "app/api");

/** Links in the client that no server route answers yet. */
const KNOWN_MISSING = ["/api/auth/anthropic/claude-code/login", "/api/onboarding/chat"];

function clientSources(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((file) => join(SRC, file))
    .filter((file) => /\.tsx?$/.test(file) && !file.endsWith(".test.ts"))
    .filter((file) => !file.startsWith(API) && !file.startsWith(__dirname));
}

/** Each "/api/..." text in a file, with the method when its call shows one. `x` replaces `${...}`. */
function apiCalls(file: string): { path: string; method?: string; at: string }[] {
  const code = readFileSync(file, "utf8");
  if (!code.includes("/api/")) return [];
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const calls: ReturnType<typeof apiCalls> = [];
  const visit = (node: ts.Node): void => {
    const text = ts.isStringLiteralLike(node)
      ? node.text
      : ts.isTemplateExpression(node)
        ? node.head.text + node.templateSpans.map((span) => `x${span.literal.text}`).join("")
        : "";
    if (text.startsWith("/api/")) {
      const call = ts.findAncestor(node, ts.isCallExpression);
      const options = call?.arguments.find(ts.isObjectLiteralExpression)?.getText() ?? "";
      const isPlainFetch = /fetch/i.test(call?.expression.getText() ?? "") && !/\bmethod\b/.test(options);
      const method = isPlainFetch ? "GET" : /method: "([A-Z]+)"/.exec(options)?.[1];
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      calls.push({ path: text.split("?")[0], method, at: `${relative(SRC, file)}:${line + 1}` });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

function hasRouteFile(path: string): boolean {
  const file = path.replace("/api/", "").replace(/^attachments\/x+/, "attachments/[id]");
  return existsSync(join(API, file, "route.ts"));
}

describe("daemon route table", () => {
  it("serves every API call the client makes", () => {
    const calls = clientSources().flatMap(apiCalls);
    const unserved = calls.filter(({ path, method }) => {
      if (hasRouteFile(path)) return false;
      const match = matchDaemonRoute(method ?? "GET", path);
      // When the call does not show its method, only the path can be checked.
      return match === 404 || (match === 405 && method !== undefined);
    });

    expect(calls.length).toBeGreaterThan(100);
    expect(unserved.filter(({ path }) => !KNOWN_MISSING.includes(path))).toEqual([]);
  });

  it("maps a web path to the daemon path", () => {
    expect(matchDaemonRoute("GET", "/api/workflow-runs/run-42")).toEqual({ path: "/api/workflow-runs/run-42" });
    expect(matchDaemonRoute("GET", "/api/settings/culture/deploys")).toEqual({ path: "/api/org/culture/deploys" });
    expect(matchDaemonRoute("POST", "/api/conversations/dm%3Aa%3Ab/archive")).toEqual({
      path: "/api/threads/dm%3Aa%3Ab/archive",
      timeoutMs: null,
    });
  });

  it("refuses paths and methods that are not listed", () => {
    expect(matchDaemonRoute("GET", "/api/tasks")).toBe(404);
    expect(matchDaemonRoute("GET", "/api/runs")).toBe(404);
    expect(matchDaemonRoute("GET", "/api/workflows/x/run/extra")).toBe(404);
    expect(matchDaemonRoute("PATCH", "/api/workflows/x")).toBe(405);
  });

  it("keeps a path segment in its place", () => {
    expect(matchDaemonRoute("GET", "/api/workflow-runs/my%20run%2F1")).toEqual({
      path: "/api/workflow-runs/my%20run%2F1",
    });
    expect(matchDaemonRoute("GET", "/api/workflow-runs/..%2F..%2Fruns")).toEqual({
      path: "/api/workflow-runs/..%2F..%2Fruns",
    });
    expect(matchDaemonRoute("GET", "/api/workflow-runs/a%3Fb%23c")).toEqual({
      path: "/api/workflow-runs/a%3Fb%23c",
    });
    for (const segment of ["..", ".", "%2e%2e", "%2E", "", "%zz"]) {
      expect(matchDaemonRoute("GET", `/api/workflow-runs/${segment}`), segment).toBe(404);
    }
  });
});
