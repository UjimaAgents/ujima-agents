/**
 * Every web API route that only passes JSON on to the daemon.
 *
 * This is an allowlist. The web server adds the daemon's machine token, so a
 * path that is not listed must never be forwarded. The daemon checks the
 * session and the organization itself; list a route here only if it does.
 *
 * A row is the methods and the path below /api. `{name}` stands for one path
 * segment. The daemon uses the same path unless `daemonPath` says otherwise.
 */
interface DaemonRouteOptions {
  daemonPath?: string;
  /** Null waits as long as the daemon needs. Default: the timeout of daemonFetch. */
  timeoutMs?: number | null;
}

const DAEMON_ROUTES: readonly [methods: string, path: string, options?: DaemonRouteOptions][] = [
  ["GET", "bootstrap"],
  ["GET", "auth/session"],
  ["GET", "auth/orgs"],
  ["POST", "auth/openai/codex/start"],
  ["GET", "auth/openai/codex/status"],
  ["GET", "auth/anthropic/claude-code/status"],

  ["GET POST", "workspaces"],
  ["GET", "workspaces/assets"],
  ["GET", "workspaces/search"],
  ["GET", "workspaces/suggestions"],
  ["DELETE", "workspaces/{workspaceId}"],

  // Roles that ship with the app. They are the same for everyone, so the daemon asks no session.
  ["GET", "roles/presets/{name}"],

  ["POST", "messages"],
  ["GET", "messages/search"],
  // Summarizing a long conversation can take minutes.
  ["POST", "conversations/{threadId}/archive", { daemonPath: "threads/{threadId}/archive", timeoutMs: null }],
  ["POST", "conversations/{threadId}/read", { daemonPath: "threads/{threadId}/read" }],
  ["GET", "conversations/{threadId}/traces", { daemonPath: "threads/{threadId}/traces" }],
  ["GET POST", "channels/{channelId}/culture"],
  ["GET DELETE", "channels/{channelId}/culture/{name}"],
  ["POST", "approvals/{approvalId}/resolve"],
  ["POST", "runs/{runId}/cancel"],
  ["POST", "runs/{runId}/pause"],
  ["GET POST", "computer/access"],
  ["GET", "runs/{runId}/screens"],
  ["GET", "runs/{runId}/jobs"],
  ["GET", "runs/{runId}/jobs/{jobId}"],
  ["POST", "runs/{runId}/jobs/{jobId}/terminate"],

  ["POST", "calls"],
  ["GET", "calls/settings"],
  ["GET", "calls/sample"],
  ["GET", "calls/{callId}"],
  ["POST", "calls/{callId}/end"],
  ["POST", "calls/{callId}/ask"],
  ["GET POST", "calls/{callId}/sound"],
  ["GET", "calls/{callId}/speech/{speechId}"],

  ["GET", "goals"],
  ["GET", "goals/{goalId}"],
  ["POST", "goals/{goalId}/implement"],
  ["PATCH", "goal-tasks/{taskId}"],
  ["PATCH", "goal-tasks/{taskId}/status"],
  ["GET", "questions"],
  ["POST", "questions/{questionId}/answer"],
  ["GET POST", "schedules"],
  ["GET PATCH DELETE", "schedules/{scheduleId}"],
  ["GET POST", "heartbeats"],
  ["GET PATCH DELETE", "heartbeats/{heartbeatId}"],
  ["GET", "self-improvement/reviews"],
  ["GET POST", "notifications/channels"],
  ["PATCH DELETE", "notifications/channels/{channelId}"],

  ["GET POST", "workflows"],
  ["GET PUT DELETE", "workflows/{workflowId}"],
  ["POST", "workflows/{workflowId}/run"],
  ["GET", "workflow-approvals"],
  ["GET", "workflow-catalog"],
  ["GET", "workflow-runs"],
  ["GET", "workflow-runs/{runId}"],
  ["GET", "workflow-runs/{runId}/artifact"],
  ["POST", "workflow-runs/{runId}/transition"],

  ["POST", "orgs/{orgId}/channels"],
  ["PATCH DELETE", "orgs/{orgId}/channels/{channelId}"],
  ["GET PUT", "orgs/{orgId}/channels/{channelId}/modes"],
  ["POST", "orgs/{orgId}/members"],
  ["PATCH DELETE", "orgs/{orgId}/members/{memberId}"],
  ["PATCH", "orgs/{orgId}/members/{memberId}/preferences"],
  ["PATCH", "orgs/{orgId}/policies"],
  ["GET DELETE", "orgs/{orgId}/policies/rules"],

  ["GET", "settings/team"],
  ["GET", "settings/token-usage"],
  ["GET PATCH", "settings/organization"],
  ["GET POST", "settings/providers"],
  ["DELETE", "settings/providers/{providerName}"],
  ["GET", "settings/providers/{providerName}/models"],
  ["POST", "settings/providers/{providerName}/test"],
  ["GET", "onboarding/decision-models"],
  ["GET", "settings/reasoning-modes"],
  ["GET", "settings/decision-models"],
  ["POST", "settings/decision-models/try"],
  ["GET POST", "settings/culture", { daemonPath: "org/culture" }],
  ["GET DELETE", "settings/culture/{name}", { daemonPath: "org/culture/{name}" }],
  ["POST", "settings/plugins/install"],
  ["GET DELETE", "settings/skills/{skillId}"],
  ["GET", "settings/governance/policy"],
  ["PATCH", "settings/governance/policy/risk-defaults"],
  ["PATCH", "settings/governance/policy/tool-rule"],
  ["GET POST", "settings/mcps"],
  ["GET", "settings/mcps/catalog"],
  ["POST", "settings/mcps/import"],
  ["GET", "settings/mcps/tier-curation-suggestions"],
  ["POST", "settings/mcps/tier-curation-suggestions/refresh"],
  ["PATCH", "settings/mcps/tier-curation-suggestions/{suggestionId}"],
  ["PATCH DELETE", "settings/mcps/{serverId}"],
  ["POST", "settings/mcps/{serverId}/test"],
  ["POST DELETE", "settings/mcps/{serverId}/sign-in"],
  ["GET", "settings/mcps/{serverId}/tools"],
  ["PATCH DELETE", "settings/mcps/{serverId}/tools/{toolName}/classification"],
  ["GET POST", "settings/agents/{agentId}/mcps"],
  ["DELETE", "settings/agents/{agentId}/mcps/{serverId}"],
  ["PATCH", "settings/agents/{agentId}/mcps/{serverId}/tier"],
  ["GET", "settings/agents/{agentId}/tools"],
  ["PUT DELETE", "settings/agents/{agentId}/tools/{serverId}/{toolName}"],
  ["GET POST", "settings/channels/{channelId}/mcps"],
  ["DELETE", "settings/channels/{channelId}/mcps/{serverId}"],
  ["PATCH", "settings/channels/{channelId}/mcps/{serverId}/tier"],
];

/** Decoded segments below /api, or null when one could leave its place in the path. */
function pathSegments(pathname: string): string[] | null {
  try {
    const segments = pathname.split("/").slice(2).map(decodeURIComponent);
    // encodeURIComponent keeps dots, and fetch() would resolve "..".
    return segments.some((segment) => ["", ".", ".."].includes(segment)) ? null : segments;
  } catch {
    return null;
  }
}

function captureParams(path: string, segments: readonly string[]): Record<string, string> | null {
  const pattern = path.split("/");
  if (pattern.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (const [index, token] of pattern.entries()) {
    if (token.startsWith("{")) params[token] = encodeURIComponent(segments[index]);
    else if (token !== segments[index]) return null;
  }
  return params;
}

/** The daemon path for a web API request, or the HTTP status that refuses it. */
export function matchDaemonRoute(
  method: string,
  pathname: string,
): { path: string; timeoutMs?: number | null } | 404 | 405 {
  const segments = pathSegments(pathname);
  if (!segments) return 404;
  let refusal: 404 | 405 = 404;
  for (const [methods, path, { daemonPath = path, timeoutMs } = {}] of DAEMON_ROUTES) {
    const params = captureParams(path, segments);
    if (!params) continue;
    if (methods.split(" ").includes(method)) {
      return { path: `/api/${daemonPath.replace(/\{\w+\}/g, (token) => params[token])}`, timeoutMs };
    }
    refusal = 405;
  }
  return refusal;
}
