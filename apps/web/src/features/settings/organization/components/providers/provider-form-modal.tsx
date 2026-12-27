"use client";

import { Button } from "@/components/ui/button";
import { useState } from "react";
import { defaultModelForProvider, isKeylessProviderKind, isRouterKind } from "@ujima/shared/browser";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Notice } from "@/components/ui/notice";
import { ModelField, useProviderModels } from "@/components/ui/provider-model-fields";
import {
  PROVIDER_OPTIONS,
  normalizeProviderKey,
  providerLabelFromToken,
  resolveInternalProviderToken,
  resolveUiProviderToken,
  resolveAuthMode,
  isOpenAIProvider,
  type ProviderAuthModeUI,
} from "@/features/providers/catalog";
import { ProviderCredentialField } from "@/features/providers/provider-credential-field";

type Props = {
  isOpen: boolean;
  orgId?: string;
  onClose: () => void;
  usedProviderNames: Set<string>;
  onSave: (name: string, apiKey: string, authMode: ProviderAuthModeUI, baseUrl: string, fallbackModel: string) => Promise<void>;
  mode?: "add" | "update";
  initialName?: string;
  initialBaseUrl?: string;
  initialFallbackModel?: string;
};

export function ProviderFormModal(props: Props) {
  if (!props.isOpen) return null;
  return <ProviderFormModalActive {...props} />;
}

function ProviderFormModalActive({
  orgId,
  onClose,
  usedProviderNames,
  onSave,
  mode = "add",
  initialName = "",
  initialBaseUrl = "",
  initialFallbackModel = "",
}: Props) {
  const defaultMode = (provider: string) =>
    provider === "openai" && !usedProviderNames.has("openai-codex") ? "codex" : "apikey";
  const [uiProvider, setUiProvider] = useState(resolveUiProviderToken(initialName));
  const [authMode, setAuthMode] = useState<ProviderAuthModeUI>(
    mode === "add" && initialName === "openai" ? defaultMode(initialName) : resolveAuthMode(initialName) ?? "apikey",
  );
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl);
  const [fallbackModel, setFallbackModel] = useState(initialFallbackModel);
  const [codexConnected, setCodexConnected] = useState(false);
  const [claudeCodeConnected, setClaudeCodeConnected] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isUpdate = mode === "update";

  const internalToken = resolveInternalProviderToken(uiProvider, authMode);
  const isCodexMode = internalToken === "openai-codex";
  const showModel = uiProvider && (!isCodexMode || codexConnected || isUpdate);
  const liveModels = useProviderModels(showModel ? orgId : undefined, [internalToken]);
  const isClaudeCodeMode = internalToken === "anthropic-claude-code";
  const canSave = Boolean(
    internalToken && (apiKey.trim() || isKeylessProviderKind(internalToken) || (isCodexMode && codexConnected) || (isClaudeCodeMode && claudeCodeConnected) || (isUpdate && (baseUrl.trim() !== initialBaseUrl.trim() || fallbackModel.trim() !== initialFallbackModel))),
  );

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(internalToken, apiKey.trim(), authMode, baseUrl.trim(), fallbackModel.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  };

  const availableOptions = isUpdate
    ? PROVIDER_OPTIONS.filter((opt) => opt.token === resolveUiProviderToken(uiProvider))
    : PROVIDER_OPTIONS.filter((opt) => {
        if (opt.token === "openai") {
          return !usedProviderNames.has("openai") || !usedProviderNames.has("openai-codex");
        }
        return !usedProviderNames.has(opt.token);
      });

  const handleProviderChange = (next: string) => {
    setUiProvider(next);
    setApiKey("");
    setBaseUrl("");
    setFallbackModel("");
    setCodexConnected(false);
    setClaudeCodeConnected(false);
    setAuthMode(defaultMode(next));
  };

  const handleAuthModeChange = (mode: ProviderAuthModeUI) => {
    setAuthMode(mode);
    setApiKey("");
    setFallbackModel("");
    setCodexConnected(false);
    setClaudeCodeConnected(false);
    if (mode === "codex") setBaseUrl("");
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={isUpdate ? `Edit ${providerLabelFromToken(normalizeProviderKey(initialName))}` : "Add provider"}
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!canSave} busy={saving} onClick={() => void handleSave()}>
            {isUpdate ? "Save provider" : "Add provider"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {isUpdate ? null : (
          <FieldShell
            label="Provider"
            htmlFor="provider"
            hint={isRouterKind(uiProvider) ? "One account for the models of many makers." : undefined}
          >
            <Select
              id="provider"
              value={uiProvider}
              onChange={(e) => handleProviderChange(e.target.value)}
              placeholder="Choose a provider"
              options={availableOptions.map((opt) => ({ value: opt.token, label: opt.label }))}
            />
          </FieldShell>
        )}

        {uiProvider ? (
          <div>
            <p className="mb-1.5 ml-1 font-bold">
              {isOpenAIProvider(uiProvider) || isClaudeCodeMode ? "Sign-in method" : uiProvider === "openrouter" ? "Account" : "API key"}
            </p>
            <ProviderCredentialField
              provider={uiProvider}
              apiKey={apiKey}
              onApiKeyChange={setApiKey}
              authMode={authMode}
              onAuthModeChange={handleAuthModeChange}
              onCodexConnectionChange={setCodexConnected}
              onClaudeCodeConnectionChange={setClaudeCodeConnected}
            />
          </div>
        ) : null}

        {uiProvider && !isCodexMode ? (
          <FieldShell label="Address" htmlFor="base-url" hint="Leave empty to use the usual address.">
            <TextInput
              id="base-url"
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://example.com/v1"
              autoComplete="off"
              spellCheck={false}
            />
          </FieldShell>
        ) : null}

        {showModel ? (
          <FieldShell
            label="Fallback model"
            htmlFor="fallback-model"
            hint="Agents use it when their own provider does not answer. Only one provider can be the fallback."
          >
            <ModelField
              id="fallback-model"
              provider={internalToken}
              value={fallbackModel}
              onChange={setFallbackModel}
              live={orgId ? liveModels[internalToken]?.models : []}
              placeholder={defaultModelForProvider(internalToken)}
            />
          </FieldShell>
        ) : null}

        {error ? <Notice kind="bad" title={error} /> : null}
      </div>
    </Modal>
  );
}
