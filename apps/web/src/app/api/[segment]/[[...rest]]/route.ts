import { proxyToDaemon } from "@/server/daemon-proxy";

// Next.js prefers the more specific route files next to this one, so only
// paths without a file of their own arrive here.
export const dynamic = "force-dynamic";

export const GET = (request: Request) => proxyToDaemon("GET", request);
export const POST = (request: Request) => proxyToDaemon("POST", request);
export const PUT = (request: Request) => proxyToDaemon("PUT", request);
export const PATCH = (request: Request) => proxyToDaemon("PATCH", request);
export const DELETE = (request: Request) => proxyToDaemon("DELETE", request);
