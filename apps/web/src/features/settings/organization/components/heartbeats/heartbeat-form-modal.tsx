"use client";

import { Button } from "@/components/ui/button";
import { useState } from "react";
import { AgentFace } from "@/components/ui/agent-face";
import { Modal } from "@/components/ui/modal";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";

export interface HeartbeatFormValues {
  name: string;
  cronExpression: string;
  prompt: string;
  channelId: string;
  memberId: string;
}

const CRON_PRESETS = [
  { value: "*/30 * * * *", label: "Every 30 minutes" },
  { value: "0 * * * *", label: "Every hour" },
  { value: "0 9 * * *", label: "Every day at 09:00" },
  { value: "0 9 * * 1-5", label: "Workdays at 09:00" },
  { value: "0 9 * * 1", label: "Mondays at 09:00" },
  { value: "custom", label: "Custom" },
] as const;

function presetForCron(cronExpression: string): string {
  return CRON_PRESETS.some((preset) => preset.value === cronExpression)
    ? cronExpression
    : "custom";
}

export function HeartbeatFormModal({
  onClose,
  mode,
  agents,
  channels,
  initialValues,
  onSubmit,
}: {
  onClose: () => void;
  mode: "create" | "edit";
  agents: Array<{ id: string; name: string; face: number }>;
  channels: Array<{ id: string; name: string }>;
  initialValues: HeartbeatFormValues;
  onSubmit: (values: HeartbeatFormValues) => Promise<void>;
}) {
  const [name, setName] = useState(initialValues.name);
  const [schedulePreset, setSchedulePreset] = useState(presetForCron(initialValues.cronExpression));
  const [cronExpression, setCronExpression] = useState(
    schedulePreset === "custom" ? initialValues.cronExpression : "",
  );
  const [prompt, setPrompt] = useState(initialValues.prompt);
  const [channelId, setChannelId] = useState(initialValues.channelId);
  // Earlier versions saved the person who made the heartbeat, who is not a choice here.
  const [memberId, setMemberId] = useState(
    agents.some((agent) => agent.id === initialValues.memberId) ? initialValues.memberId : "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setError(null);
    onClose();
  };

  const submit = async () => {
    const resolvedCron = schedulePreset === "custom" ? cronExpression.trim() : schedulePreset;
    if (!name.trim() || !resolvedCron || !prompt.trim() || !channelId || !memberId) return;
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        name: name.trim(),
        cronExpression: resolvedCron,
        prompt: prompt.trim(),
        channelId,
        memberId,
      });
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save heartbeat.");
    } finally {
      setSaving(false);
    }
  };

  const canSave = Boolean(
    name.trim() &&
      prompt.trim() &&
      channelId &&
      memberId &&
      (schedulePreset !== "custom" || cronExpression.trim()),
  );

  return (
    <Modal
      isOpen
      onClose={close}
      title={mode === "create" ? "New heartbeat" : "Edit heartbeat"}
      footer={
        <>
          <Button kind="soft" onClick={close}>
            Cancel
          </Button>
          <Button busy={saving} disabled={!canSave} onClick={() => void submit()}>
            {saving ? "Saving…" : mode === "create" ? "Create heartbeat" : "Save"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FieldShell label="Name" htmlFor="heartbeat-name">
          <TextInput id="heartbeat-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Daily check-in" />
        </FieldShell>

        <div className="grid gap-4 sm:grid-cols-2">
          <FieldShell label="Agent" htmlFor="heartbeat-agent" error={agents.length === 0 ? "Add an agent first." : undefined}>
            <Select
              id="heartbeat-agent"
              ariaLabel="Agent"
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              placeholder="Choose an agent"
              options={agents.map((agent) => ({ value: agent.id, label: agent.name, leading: <AgentFace name={agent.name} index={agent.face} size={20} /> }))}
            />
          </FieldShell>
          <FieldShell label="Channel" htmlFor="heartbeat-channel" error={channels.length === 0 ? "Add a channel first." : undefined}>
            <Select
              id="heartbeat-channel"
              ariaLabel="Channel"
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              placeholder="Choose a channel"
              options={channels.map((channel) => ({ value: channel.id, label: `#${channel.name}` }))}
            />
          </FieldShell>
        </div>

        <FieldShell label="Instructions" htmlFor="heartbeat-prompt" hint="The agent posts only when it has something to report.">
          <TextArea
            id="heartbeat-prompt"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="What should the agent do on each run?"
          />
        </FieldShell>

        <div>
          <p className="mb-1.5 ml-1 font-bold">Frequency</p>
          <div role="group" aria-label="Frequency" className="flex flex-wrap gap-2">
            {CRON_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                aria-pressed={schedulePreset === preset.value}
                onClick={() => setSchedulePreset(preset.value)}
                className="h-9.5 rounded-full bg-fill px-4 text-sub font-medium aria-pressed:bg-accent aria-pressed:font-bold aria-pressed:text-white"
              >
                {preset.label}
              </button>
            ))}
          </div>
          {schedulePreset === "custom" ? (
            <TextInput
              id="heartbeat-cron"
              aria-label="Custom rule"
              className="mt-2 font-mono"
              value={cronExpression}
              onChange={(e) => setCronExpression(e.target.value)}
              placeholder="0 9 * * 1-5"
            />
          ) : null}
        </div>

        {error ? <Notice kind="bad" title={error} /> : null}
      </div>
    </Modal>
  );
}
