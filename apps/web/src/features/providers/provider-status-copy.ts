import { isKeylessProviderKind } from "@ujima/shared/browser";
import { isCodexProvider, isClaudeCodeProvider, type ProviderAuthModeUI } from "./catalog";

type ProviderAuthMode = ProviderAuthModeUI | "chatgpt";

export function credentialStatusLabel(providerName: string, hasKey: boolean, authMode?: ProviderAuthMode) {
  if (isClaudeCodeProvider(providerName) || authMode === "claude-code") {
    return hasKey ? "Local Claude Code login" : "Needs Claude Code login";
  }
  if (isCodexProvider(providerName) || authMode === "codex" || authMode === "chatgpt") {
    return hasKey ? "ChatGPT account" : "Sign in with ChatGPT";
  }
  if (isKeylessProviderKind(providerName)) return "Local server, no API key needed";
  return hasKey ? "API key configured" : "Not configured";
}
