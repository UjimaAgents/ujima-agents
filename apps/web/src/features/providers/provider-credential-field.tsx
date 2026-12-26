"use client";

import { useEffect, useState, type ReactNode } from "react";
import { isRouterKind, ROUTERS } from "@ujima/shared/browser";
import { TextInput } from "@/components/ui/form-fields";
import { CheckCircle2, ExternalLink, Copy, Check, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/parts";
import {
  isCodexProvider,
  isClaudeCodeProvider,
  isOpenAIProvider,
  isAnthropicProvider,
  providerLabelFromToken,
  type ProviderAuthModeUI,
} from "./catalog";
import { OpenRouterSignInButton, canSignInToOpenRouter } from "./openrouter-sign-in";
import { clientFetchJson } from "@/lib/client-api";

export function ProviderCredentialField({
  provider,
  apiKey,
  onApiKeyChange,
  authMode,
  onAuthModeChange,
  onCodexConnectionChange,
  onClaudeCodeConnectionChange,
  onSignedIn = onApiKeyChange,
}: {
  provider: string;
  apiKey: string;
  onApiKeyChange: (apiKey: string) => void;
  authMode?: ProviderAuthModeUI;
  onAuthModeChange?: (mode: ProviderAuthModeUI) => void;
  onCodexConnectionChange?: (connected: boolean) => void;
  onClaudeCodeConnectionChange?: (connected: boolean) => void;
  /** Set to go on as soon as a sign-in brings a key. */
  onSignedIn?: (apiKey: string) => void;
}) {
  const [typesKey, setTypesKey] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const isOpenAI = isOpenAIProvider(provider);
  const isAnthropic = isAnthropicProvider(provider);
  const isCodex = isCodexProvider(provider);
  const isClaudeCode = isClaudeCodeProvider(provider);
  // An explicit authMode wins so the user can switch a subscription provider back to an API key.
  const effectiveMode: ProviderAuthModeUI = authMode ?? (isCodex ? "codex" : isClaudeCode ? "claude-code" : "apikey");

  const [loginState, setLoginState] = useState<
    "checking" | "idle" | "starting" | "authorizing" | "completed" | "failed"
  >("checking");
  const [userCode, setUserCode] = useState("");
  const [verificationUrl, setVerificationUrl] = useState("");
  const [loginId, setLoginId] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [copied, setCopied] = useState(false);

  // Check initial login status
  useEffect(() => {
    if (effectiveMode !== "codex") {
      onCodexConnectionChange?.(false);
      return;
    }
    onCodexConnectionChange?.(false);

    let active = true;
    async function checkStatus() {
      try {
        const body = await clientFetchJson<{ status?: string }>(
          "/api/auth/openai/codex/status?loginId=check",
          {},
          "Unable to check Codex connection.",
        );
        if (!active) return;
        if (body.status === "completed") {
          setLoginState("completed");
          onCodexConnectionChange?.(true);
        } else {
          setLoginState("idle");
          onCodexConnectionChange?.(false);
        }
      } catch {
        if (active) {
          setLoginState("idle");
          onCodexConnectionChange?.(false);
        }
      }
    }
    void checkStatus();
    return () => {
      active = false;
    };
  }, [effectiveMode, onCodexConnectionChange]);

  // Claude Code detection: check ~/.claude/ directory
  const [claudeCodeState, setClaudeCodeState] = useState<
    "checking" | "idle" | "completed" | "failed"
  >("checking");
  const [claudeCodeRefresh, setClaudeCodeRefresh] = useState(0);
  useEffect(() => {
    if (effectiveMode !== "claude-code") {
      onClaudeCodeConnectionChange?.(false);
      return;
    }
    onClaudeCodeConnectionChange?.(false);
    let active = true;
    async function checkClaudeCode() {
      try {
        const body = await clientFetchJson<{ status?: string }>(
          "/api/auth/anthropic/claude-code/status",
          {},
          "Unable to check Claude Code connection.",
        );
        if (!active) return;
        if (body.status === "connected") {
          setClaudeCodeState("completed");
          onClaudeCodeConnectionChange?.(true);
        } else {
          setClaudeCodeState("idle");
          onClaudeCodeConnectionChange?.(false);
        }
      } catch {
        if (active) setClaudeCodeState("idle");
      }
    }
    void checkClaudeCode();
    return () => { active = false; };
  }, [effectiveMode, onClaudeCodeConnectionChange, claudeCodeRefresh]);

  // Handle polling during authorization
  useEffect(() => {
    if (loginState !== "authorizing" || !loginId) return;

    let active = true;
    let timer: NodeJS.Timeout;

    async function poll() {
      try {
        const body = await clientFetchJson<{ status?: string; error?: string }>(
          `/api/auth/openai/codex/status?loginId=${encodeURIComponent(loginId)}`,
          {},
          "Unable to check Codex authorization.",
        );
        if (!active) return;
        if (body.status === "completed") {
          setLoginState("completed");
          onCodexConnectionChange?.(true);
        } else if (body.status === "failed" || body.status === "timeout") {
          setLoginState("failed");
          setErrorMsg(body.error || "Authorization failed or timed out.");
          onCodexConnectionChange?.(false);
        } else {
          timer = setTimeout(poll, 2000);
        }
      } catch {
        if (active) timer = setTimeout(poll, 2000);
      }
    }

    timer = setTimeout(poll, 2000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [loginState, loginId, onCodexConnectionChange]);

  const handleStartLogin = async () => {
    setLoginState("starting");
    setErrorMsg("");
    try {
      const data = await clientFetchJson<{
        userCode: string;
        verificationUrl: string;
        loginId: string;
      }>("/api/auth/openai/codex/start", { method: "POST" }, "Failed to start login flow.");
      setUserCode(data.userCode);
      setVerificationUrl(data.verificationUrl);
      setLoginId(data.loginId);
      setLoginState("authorizing");
      onCodexConnectionChange?.(false);
    } catch (err) {
      setLoginState("failed");
      setErrorMsg(err instanceof Error ? err.message : String(err));
      onCodexConnectionChange?.(false);
    }
  };

  const handleCopyCode = () => {
    void navigator.clipboard.writeText(userCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const keyInput = (placeholder: string, inputClassName?: string) => (
    <TextInput
      id="providerApiKey"
      type="password"
      aria-label={provider ? `${providerLabelFromToken(provider)} API key` : "API key"}
      value={apiKey}
      onChange={(e) => onApiKeyChange(e.target.value)}
      className={inputClassName}
      placeholder={placeholder}
    />
  );

  if (provider === "openrouter") {
    if (signedIn && apiKey) return <Connected>Signed in to OpenRouter</Connected>;
    if (!typesKey && canSignInToOpenRouter()) {
      return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2.5">
          <OpenRouterSignInButton
            onKey={(key) => {
              setSignedIn(true);
              onSignedIn(key);
            }}
          />
          <Button kind="ghost" onClick={() => setTypesKey(true)}>
            I have a key
          </Button>
        </div>
      );
    }
  }

  if (!isOpenAI && !isAnthropic) {
    return (
      <div className="flex gap-2">
        {keyInput(provider ? `${providerLabelFromToken(provider)} API key` : "Provider API key", "min-w-0 flex-1")}
        {isRouterKind(provider) ? (
          <Button kind="ghost" size="lg" href={ROUTERS[provider].keyPage}>
            Get a key
            <ExternalLink aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    );
  }

  const subscriptionMode = isOpenAI ? "codex" : "claude-code";
  const recheck = () => setClaudeCodeRefresh((value) => value + 1);

  return (
    <div className="min-w-0 flex-1 space-y-3">
      {onAuthModeChange ? (
        <Segmented
          label="Sign-in method"
          value={effectiveMode}
          onChange={onAuthModeChange}
          options={[
            { value: "apikey", label: "API key" },
            { value: subscriptionMode, label: isOpenAI ? "Codex" : "Claude Code" },
          ]}
        />
      ) : null}

      {effectiveMode === "apikey" ? (
        keyInput(isOpenAI ? "OpenAI API key (sk-…)" : "Anthropic API key (sk-ant-…)")
      ) : effectiveMode === "claude-code" ? (
        <>
          {claudeCodeState === "checking" && <Checking>Checking Claude Code login…</Checking>}
          {claudeCodeState === "idle" && (
            <Panel title="Use your Claude Code login">
              <p className="text-small text-mute">
                Run <code className="font-mono">claude auth login</code>, then refresh.
              </p>
              <Button kind="soft" size="sm" onClick={recheck}>
                <RefreshCw aria-hidden="true" />
                Refresh
              </Button>
            </Panel>
          )}
          {claudeCodeState === "completed" && (
            <Panel title={<Connected>Claude Code connected</Connected>}>
              <Button kind="soft" size="sm" onClick={recheck}>
                <RefreshCw aria-hidden="true" />
                Recheck
              </Button>
            </Panel>
          )}
        </>
      ) : (
        <>
          {loginState === "checking" && <Checking>Checking Codex login…</Checking>}
          {loginState === "idle" && (
            <Panel title="Use your Codex login">
              <p className="text-small text-mute">ChatGPT Plus or Pro, no API key.</p>
              <Button size="sm" onClick={handleStartLogin}>
                Connect Codex
              </Button>
            </Panel>
          )}
          {loginState === "starting" && <Checking>Starting login…</Checking>}
          {loginState === "authorizing" && (
            <Panel title="Waiting for OpenAI">
              <div className="flex w-full items-center justify-between gap-3 rounded-field border border-line px-4 py-2">
                <span className="font-mono text-section tracking-wider select-all">{userCode}</span>
                <Button kind="soft" size="xs" onClick={handleCopyCode}>
                  {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                  {copied ? "Copied" : "Copy code"}
                </Button>
              </div>
              <p className="text-small text-mute">
                <a
                  href={verificationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-accent-ink underline"
                >
                  Open device page
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
                <span className="ml-2">Paste the code there.</span>
              </p>
            </Panel>
          )}
          {loginState === "completed" && (
            <Panel title={<Connected>Codex connected</Connected>}>
              <Button kind="soft" size="sm" onClick={handleStartLogin}>
                <RefreshCw aria-hidden="true" />
                Reconnect
              </Button>
            </Panel>
          )}
          {loginState === "failed" && (
            <Notice
              kind="bad"
              title="Login failed"
              body={errorMsg}
              actions={
                <Button kind="card" size="sm" onClick={handleStartLogin}>
                  Try again
                </Button>
              }
            />
          )}
        </>
      )}
    </div>
  );
}

function Panel({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2.5 rounded-group border border-line bg-card p-4">
      <p className="font-bold">{title}</p>
      {children}
    </div>
  );
}

function Checking({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 py-2 text-small text-mute">
      <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
      {children}
    </p>
  );
}

function Connected({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-good-ink">
      <CheckCircle2 className="size-5" aria-hidden="true" />
      {children}
    </span>
  );
}
