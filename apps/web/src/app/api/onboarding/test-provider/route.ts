import type { OnboardingTestProviderRequest } from "@ujima/api-schema";
import { NextResponse } from "next/server";
import { parseApiError, upstreamUnavailable } from "@/server/api-response";
import { daemonFetch } from "@/server/ujima-daemon";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { code: "ERR_FORBIDDEN", message: "Invalid request origin." },
      { status: 403 },
    );
  }
  try {
    const payload = (await request.json().catch(() => null)) as Partial<OnboardingTestProviderRequest> | null;
    if (
      !payload ||
      typeof payload.provider !== "string" ||
      !payload.provider.trim() ||
      (payload.apiKey !== undefined && typeof payload.apiKey !== "string") ||
      (payload.baseUrl !== undefined && typeof payload.baseUrl !== "string") ||
      (payload.model !== undefined && typeof payload.model !== "string")
    ) {
      return NextResponse.json(
        { code: "ERR_BAD_REQUEST", message: "Invalid provider test request." },
        { status: 400 },
      );
    }

    const response = await daemonFetch("/api/onboarding/test-provider", {
      method: "POST",
      body: JSON.stringify({
        provider: payload.provider,
        apiKey: payload.apiKey,
        baseUrl: payload.baseUrl,
        model: payload.model,
      }),
    });
    const body = await response.json().catch(() => null);

    if (!response.ok) {
      return NextResponse.json(
        parseApiError(body, "Unable to test the provider right now."),
        { status: response.status },
      );
    }

    return NextResponse.json(body, { status: response.status });
  } catch {
    return NextResponse.json(
      upstreamUnavailable("Ujima isn't running, so the connection can't be tested. Start it with: ujima start"),
      { status: 503 },
    );
  }
}

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}
