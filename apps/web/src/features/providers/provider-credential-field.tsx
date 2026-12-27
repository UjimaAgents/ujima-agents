"use client";

import { useEffect, useState, type ReactNode } from "react";
import { isRouterKind, ROUTERS } from "@ujima/shared/browser";
import { TextInput } from "@/components/ui/form-fields";
import { CheckCircle2, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { ChatGPTSignIn } from "./chatgpt-sign-in";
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

  const recheck = () => setClaudeCodeRefresh((value) => value + 1);

  return (
    <div className="min-w-0 flex-1 space-y-3">
      {onAuthModeChange ? (
        <Segmented
          label="Sign-in method"
          value={effectiveMode}
          onChange={(mode) => { if (mode !== effectiveMode) onAuthModeChange(mode); }}
          options={isOpenAI ? [
            { value: "codex", label: "ChatGPT" },
            { value: "apikey", label: "API key" },
          ] : [
            { value: "apikey", label: "API key" },
            { value: "claude-code", label: "Claude Code" },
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
        <ChatGPTSignIn onChange={onCodexConnectionChange} />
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
