"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

const SITE = "https://openrouter.ai";
/** The tab that comes back from OpenRouter tells this one. Its page is /openrouter. */
export const OPENROUTER_TAB = "ujima-openrouter";

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** OpenRouter only sends people back to localhost or to an https address. */
export const canSignInToOpenRouter = () =>
  typeof window !== "undefined" && (location.hostname === "localhost" || location.protocol === "https:");

async function openRouterKey(code: string, verifier: string): Promise<string> {
  const response = await fetch(`${SITE}/api/v1/auth/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
  });
  const { key } = (await response.json().catch(() => ({}))) as { key?: string };
  if (!response.ok || !key) throw new Error("OpenRouter did not finish the sign-in. Try again.");
  return key;
}

/** Opens OpenRouter in a new tab, so that nothing typed on this page is lost, and brings back a key. */
export function OpenRouterSignInButton({ onKey, className }: { onKey: (key: string) => void; className?: string }) {
  const [verifier, setVerifier] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!verifier) return;
    const tab = new BroadcastChannel(OPENROUTER_TAB);
    tab.onmessage = ({ data }: MessageEvent<{ code?: string }>) => {
      setVerifier(null);
      if (!data.code) return setError("OpenRouter did not give access. Try again.");
      openRouterKey(data.code, verifier).then(onKey, (cause: Error) => setError(cause.message));
    };
    return () => tab.close();
  }, [onKey, verifier]);

  const start = async () => {
    setError(null);
    // Opened before the first await, or the browser blocks it.
    const tab = window.open("", "_blank");
    if (!tab) return setError("Your browser blocked the new tab. Allow it and try again.");
    tab.opener = null;
    const secret = base64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    setVerifier(secret);
    tab.location.href = `${SITE}/auth?${new URLSearchParams({
      callback_url: `${location.origin}/openrouter`,
      code_challenge: base64url(new Uint8Array(challenge)),
      code_challenge_method: "S256",
      key_label: "Ujima",
    })}`;
  };

  return (
    <>
      <Button className={className} onClick={() => void start()}>
        {verifier ? "Open OpenRouter again" : "Sign in with OpenRouter"}
        <ChevronRight aria-hidden="true" />
      </Button>
      {verifier ? <p role="status" className="basis-full text-sub text-mute">Approve Ujima in the new tab. This page goes on by itself.</p> : null}
      {error ? <p role="alert" className="basis-full text-sub font-semibold text-bad-ink">{withSettingsLinks(error)}</p> : null}
    </>
  );
}
