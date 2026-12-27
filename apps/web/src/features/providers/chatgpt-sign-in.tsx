"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clientFetchJson } from "@/lib/client-api";

type Login = { loginId: string; verificationUrl: string; userCode?: string };
type State = "checking" | "ready" | "existing" | "starting" | "connected" | Login;

function status(id: string) {
  return clientFetchJson<{ status: string }>(`/api/auth/openai/codex/status?loginId=${encodeURIComponent(id)}`, {
    cache: "no-store", signal: AbortSignal.timeout(10_000),
  });
}

function cancel(login: Login) {
  void clientFetchJson(`/api/auth/openai/codex/start?method=cancel&loginId=${encodeURIComponent(login.loginId)}`, {
    method: "POST", keepalive: true,
  }).catch(() => {});
}

export function ChatGPTSignIn({ onChange }: { onChange?: (connected: boolean) => void }) {
  const [state, setState] = useState<State>("checking");
  const [error, setError] = useState("");
  const [copy, setCopy] = useState("Copy code");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    void status("check").then(
      (result) => { if (active) setState(result.status === "completed" ? "existing" : "ready"); },
      () => { if (active) setState("ready"); },
    );
    return () => {
      mounted.current = false;
      active = false;
    };
  }, []);

  useEffect(() => {
    onChange?.(state === "connected");
  }, [state, onChange]);

  useEffect(() => {
    if (typeof state !== "object") return;
    const login = state;
    let active = true;
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 10 * 60_000;
    async function poll() {
      const result = await status(login.loginId).catch(() => null);
      if (!active) return;
      if (result?.status === "completed") {
        done = true;
        setState("connected");
      } else if ((!result || result.status === "pending") && Date.now() < deadline) {
        timer = setTimeout(poll, 1500);
      } else {
        setError("Sign-in didn’t finish. Please try again.");
        setState("ready");
      }
    }
    timer = setTimeout(poll, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
      if (!done) cancel(login);
    };
  }, [state]);

  async function start(method: "browser" | "device" | "existing" = "browser") {
    if (method === "browser" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) {
      method = "device";
    }
    // Open on the click itself so browsers don't block the redirect after the request.
    const tab = method === "browser" ? window.open("about:blank", "_blank") : null;
    if (tab) tab.opener = null;
    setState("starting");
    setError("");
    setCopy("Copy code");
    try {
      const result = await clientFetchJson<Login | { connected: boolean }>(
        `/api/auth/openai/codex/start?method=${method}`, { method: "POST", signal: AbortSignal.timeout(30_000) },
      );
      if (!mounted.current) {
        tab?.close();
        if ("loginId" in result) cancel(result);
        return;
      }
      if ("connected" in result) {
        if (!result.connected) setError("We couldn’t verify that account. Sign in again to continue.");
        setState(result.connected ? "connected" : "ready");
        return;
      }
      setState(result);
      if (result.userCode) tab?.close();
      else if (tab && !tab.closed) tab.location.replace(result.verificationUrl);
    } catch {
      tab?.close();
      setError("Couldn’t connect to ChatGPT. Check your connection and try again.");
      setState("ready");
    }
  }

  if (state === "checking" || state === "starting") {
    return (
      <p role="status" className="flex items-center gap-2 text-small text-mute">
        <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
        {state === "checking" ? "Checking for an account…" : "Connecting to ChatGPT…"}
      </p>
    );
  }

  if (typeof state === "object") {
    const { userCode, verificationUrl } = state;
    return (
      <div className="space-y-2 rounded-group border border-line bg-card p-4">
        <p role="status">{userCode ? "Enter this code in ChatGPT." : "Finish signing in with ChatGPT in the new tab."}</p>
        {userCode && (
          <div className="flex flex-wrap items-center gap-3">
            <code className="text-section tracking-wider select-all">{userCode}</code>
            <Button kind="soft" size="xs" onClick={async () => {
              try {
                await navigator.clipboard.writeText(userCode);
                setCopy("Copied");
              } catch {
                setCopy("Select the code to copy it");
              }
            }}>{copy}</Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <a className="inline-flex items-center gap-1 font-semibold text-accent-ink underline" href={verificationUrl} target="_blank" rel="noreferrer">
            Open ChatGPT <ExternalLink className="size-4" aria-hidden="true" />
          </a>
          {!userCode && <Button kind="ghost" size="sm" onClick={() => void start("device")}>Use a code instead</Button>}
          <Button kind="ghost" size="sm" onClick={() => setState("ready")}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {error && <p role="alert" className="text-small text-bad-ink">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {state === "connected" ? (
          <span role="status" className="flex items-center gap-2 text-good-ink">
            <CheckCircle2 className="size-5" aria-hidden="true" /> ChatGPT connected
          </span>
        ) : state === "existing" ? (
          <Button onClick={() => void start("existing")}>Use existing ChatGPT account</Button>
        ) : (
          <Button onClick={() => void start()}>Sign in with ChatGPT</Button>
        )}
        {state !== "ready" && (
          <Button kind="ghost" size="sm" onClick={() => void start()}>Use another account</Button>
        )}
      </div>
    </div>
  );
}
