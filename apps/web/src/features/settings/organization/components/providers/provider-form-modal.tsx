"use client";

import { useState } from "react";
import { defaultModelForProvider, isKeylessProviderKind } from "@ujima/shared/browser";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { TextInput } from "@/components/ui/form-fields";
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
import { SettingsPrimaryButton } from "@/features/settings/shared/settings-buttons";

export function ProviderFormModal(props: {
  isOpen: boolean;
  orgId?: string;
  onClose: () => void;
  usedProviderNames: Set<string>;
  onSave: (name: string, apiKey: string, authMode: ProviderAuthModeUI, baseUrl: string, fallbackModel: string) => Promise<void>;
  mode?: "add" | "update";
  initialName?: string;
  initialBaseUrl?: string;
  initialFallbackModel?: string;
}) {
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
}: {
  isOpen: boolean;
  orgId?: string;
  onClose: () => void;
  usedProviderNames: Set<string>;
  onSave: (name: string, apiKey: string, authMode: ProviderAuthModeUI, baseUrl: string, fallbackModel: string) => Promise<void>;
  mode?: "add" | "update";
  initialName?: string;
  initialBaseUrl?: string;
  initialFallbackModel?: string;
}) {
  const [uiProvider, setUiProvider] = useState(resolveUiProviderToken(initialName));
  const [authMode, setAuthMode] = useState<ProviderAuthModeUI>(
    resolveAuthMode(initialName) ?? "apikey",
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
  const liveModels = useProviderModels(isUpdate ? orgId : undefined, [internalToken]);
  const isCodexMode = internalToken === "openai-codex";
  const isClaudeCodeMode = internalToken === "anthropic-claude-code";
  const canSave = Boolean(
    internalToken && (apiKey.trim() || isKeylessProviderKind(internalToken) || (isCodexMode && codexConnected) || (isClaudeCodeMode && claudeCodeConnected) || (isUpdate && (baseUrl.trim() !== initialBaseUrl.trim() || fallbackModel.trim() !== initialFallbackModel))),
  );

  const handleClose = () => onClose();

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(internalToken, apiKey.trim(), authMode, baseUrl.trim(), fallbackModel.trim());
      handleClose();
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
    setAuthMode("apikey");
  };

  const handleAuthModeChange = (mode: ProviderAuthModeUI) => {
    setAuthMode(mode);
    setCodexConnected(false);
    setClaudeCodeConnected(false);
    if (mode === "codex") setBaseUrl("");
  };

  return (
    <Modal
      isOpen
      onClose={handleClose}
      title={isUpdate ? providerLabelFromToken(normalizeProviderKey(initialName)) : "Add provider"}
    >
      <div className="space-y-4">
        <div>
          <label className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Provider</label>
          <div className="mt-2">
            {isUpdate ? (
              <p className="text-sm text-zinc-700 dark:text-zinc-300">
                {providerLabelFromToken(normalizeProviderKey(initialName))}
              </p>
            ) : (
              <Select
                value={uiProvider}
                onChange={(e) => handleProviderChange(e.target.value)}
                placeholder="Select provider"
                options={availableOptions.map((opt) => ({ value: opt.token, label: opt.label }))}
              />
            )}
          </div>
        </div>

        {uiProvider ? (
          <div>
            <label className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {isOpenAIProvider(uiProvider) || isClaudeCodeMode ? "Connection" : "API key"}
            </label>
            <div className="mt-2">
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
          </div>
        ) : null}

        {uiProvider && !isCodexMode ? (
          <div>
            <label className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Base URL <span className="font-normal text-zinc-500 dark:text-zinc-400">(optional)</span>
            </label>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Custom endpoint. Leave blank for default.
            </p>
            <div className="mt-2">
              <TextInput
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://example.com/v1"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
        ) : null}

        {uiProvider ? (
          <div>
            <label htmlFor="fallback-model" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Fallback model <span className="font-normal text-zinc-500 dark:text-zinc-400">(optional)</span>
            </label>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Agents use this model when their own provider is down or limiting requests. Only one provider can be
              the fallback.
            </p>
            <div className="mt-2">
              <ModelField
                id="fallback-model"
                provider={internalToken}
                value={fallbackModel}
                onChange={setFallbackModel}
                live={isUpdate ? liveModels[internalToken] : []}
                placeholder={defaultModelForProvider(internalToken)}
              />
            </div>
          </div>
        ) : null}

        {error ? <p className="text-xs text-red-600 dark:text-red-400">{error}</p> : null}

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-xl px-4 py-2 text-sm font-semibold text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900"
          >
            Cancel
          </button>
          <SettingsPrimaryButton disabled={saving || !canSave} onClick={() => void handleSave()}>
            {saving ? "Saving…" : "Save"}
          </SettingsPrimaryButton>
        </div>
      </div>
    </Modal>
  );
}
