"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Bell, Check, ExternalLink, MessageSquare, Plug, Plus, Trash2 } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Group, Loading, Row, Section, Segmented, Tile, Toggle } from "@/components/ui/parts";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";
import {
  desktopAlertsEnabled,
  desktopAlertsSupported,
  setDesktopAlerts,
} from "@/features/workspace/desktop-alerts";

type Provider = "telegram" | "whatsapp" | "webhook";
type Events = "questions" | "messages" | "both";

const PROVIDERS = [
  { value: "telegram", label: "Telegram" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "webhook", label: "Webhook" },
] as const;

interface NotificationChannel {
  id: string;
  provider: Provider;
  config: {
    chatId?: string;
    phone?: string;
    webhookUrl?: string;
    botTokenConfigured?: boolean;
    apiKeyConfigured?: boolean;
  };
  enabled: boolean;
  notifyMessages: boolean;
  notifyApprovals: boolean;
}

function DesktopAlertsToggle() {
  const [enabled, setEnabled] = useState(desktopAlertsEnabled);
  const [blocked, setBlocked] = useState(false);

  const change = async (on: boolean) => {
    const next = await setDesktopAlerts(on);
    setEnabled(next);
    setBlocked(on && !next);
  };

  return (
    <div className="flex flex-col gap-2">
      <Group>
        <Row
          leading={<Tile icon={Bell} />}
          primary="Alerts in this browser"
          secondary="When an agent has a question or needs an approval, and Ujima is not in front"
          actions={<Toggle label="Alerts in this browser" checked={enabled} onChange={(on) => void change(on)} />}
        />
      </Group>
      {blocked ? (
        <Notice
          kind="bad"
          title={
            desktopAlertsSupported()
              ? "Your browser blocks notifications for this site. Allow them in the site settings, then try again."
              : "This browser cannot show desktop alerts for this address."
          }
        />
      ) : null}
    </div>
  );
}

export function NotificationsTab() {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [formProvider, setFormProvider] = useState<Provider>("telegram");
  const [formEvents, setFormEvents] = useState<Events>("both");
  const [guideProvider, setGuideProvider] = useState<Provider | null>(null);
  const [formBotToken, setFormBotToken] = useState("");
  const [formChatId, setFormChatId] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formApiKey, setFormApiKey] = useState("");
  const [formWebhookUrl, setFormWebhookUrl] = useState("");

  const fetched = useRef(false);
  const resetNotificationForm = () => {
    setShowForm(false);
    setFormBotToken("");
    setFormChatId("");
    setFormPhone("");
    setFormApiKey("");
    setFormWebhookUrl("");
  };
  const fetchChannels = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const data = await clientFetchJson<{ channels?: NotificationChannel[] }>(
        "/api/notifications/channels",
        {},
        "Failed to fetch",
      );
      setChannels(data.channels ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (fetched.current) return;
    fetched.current = true;
    fetchChannels().catch(() => undefined);
  }, [fetchChannels]);

  const createChannel = async () => {
    const config: Record<string, string> = {};
    if (formProvider === "telegram") {
      if (!formBotToken || !formChatId) return;
      config.botToken = formBotToken;
      config.chatId = formChatId;
    } else if (formProvider === "whatsapp") {
      if (!formPhone || !formApiKey) return;
      config.phone = formPhone;
      config.apiKey = formApiKey;
    } else {
      if (!formWebhookUrl) return;
      config.webhookUrl = formWebhookUrl;
    }
    setSaving(true); setError(null);
    try {
      await clientFetchJson<unknown>("/api/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: formProvider,
          config,
          notifyApprovals: formEvents !== "messages",
          notifyMessages: formEvents !== "questions",
        }),
      }, "Failed to create");
      resetNotificationForm();
      await fetchChannels();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally { setSaving(false); }
  };

  const deleteChannel = async (id: string) => {
    try {
      await clientFetchVoid(`/api/notifications/channels/${id}`, { method: "DELETE" }, "Failed to delete");
      setChannels((prev) => prev.filter((c) => c.id !== id));
      setDeleteConfirm(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const toggleProp = async (id: string, key: "enabled" | "notifyMessages" | "notifyApprovals") => {
    const ch = channels.find((c) => c.id === id);
    if (!ch) return;
    try {
      await clientFetchJson<unknown>(`/api/notifications/channels/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: !ch[key] }),
      }, "Failed to update");
      setChannels((prev) => prev.map((c) => c.id === id ? { ...c, [key]: !c[key] } : c));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  };

  if (loading) return <Loading label="Loading delivery channels…" />;

  const formReady =
    formProvider === "telegram" ? formBotToken && formChatId : formProvider === "whatsapp" ? formPhone && formApiKey : formWebhookUrl;
  const eventToggle = (channel: NotificationChannel, key: "notifyApprovals" | "notifyMessages", label: string) => (
    <button
      type="button"
      aria-pressed={channel[key]}
      onClick={() => void toggleProp(channel.id, key)}
      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-fill px-3 text-small font-bold text-mute aria-pressed:bg-tint-strong aria-pressed:text-accent-ink"
    >
      {channel[key] ? <Check className="size-3.5" aria-hidden="true" /> : null}
      {label}
    </button>
  );

  return (
    <>
      <DesktopAlertsToggle />
      <Section
        title="Delivery channels"
        description="Where Ujima sends questions and new messages"
        actions={
          <Button kind="soft" size="sm" onClick={() => setShowForm(true)}>
            <Plus aria-hidden="true" />
            Add
          </Button>
        }
      >
        {error && !showForm ? <Notice kind="bad" title={error} /> : null}

        {channels.length === 0 ? (
          error ? null : <EmptyState icon={Bell} title="No delivery channels" description="Add Telegram, WhatsApp or a webhook to hear from your agents away from here." />
        ) : (
          <Group label="Delivery channels">
            {channels.map((channel) => {
              const { chatId, phone, webhookUrl } = channel.config;
              const name = PROVIDERS.find((item) => item.value === channel.provider)?.label ?? channel.provider;
              return (
                <Row
                  key={channel.id}
                  leading={<Tile icon={channel.provider === "webhook" ? Plug : MessageSquare} />}
                  primary={name}
                  secondary={channel.provider === "telegram" && chatId ? `Chat ${chatId}` : channel.provider === "whatsapp" ? phone : webhookUrl}
                  actions={
                    <>
                      {eventToggle(channel, "notifyApprovals", "Questions")}
                      {eventToggle(channel, "notifyMessages", "Messages")}
                      <IconButton label={`Delete ${name}`} onClick={() => setDeleteConfirm(channel.id)}>
                        <Trash2 />
                      </IconButton>
                      <Toggle label={`Send to ${name}`} checked={channel.enabled} onChange={() => void toggleProp(channel.id, "enabled")} />
                    </>
                  }
                />
              );
            })}
          </Group>
        )}
      </Section>

      <Modal
        isOpen={showForm}
        onClose={resetNotificationForm}
        title="Add delivery channel"
        contentClassName="max-w-112"
        footer={
          <>
            <Button kind="soft" onClick={resetNotificationForm}>
              Cancel
            </Button>
            <Button busy={saving} disabled={!formReady} onClick={() => void createChannel()}>
              {saving ? "Adding…" : "Add"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <p className="mb-1.5 ml-1 font-bold">Service</p>
            <Segmented label="Service" options={PROVIDERS} value={formProvider} onChange={setFormProvider} />
          </div>
          {formProvider === "telegram" ? (
            <>
              <FieldShell label="Bot token" htmlFor="notify-bot-token" hint="Make a bot with @BotFather in Telegram. It gives you the token.">
                <TextInput id="notify-bot-token" type="password" value={formBotToken} onChange={(e) => setFormBotToken(e.target.value)} />
              </FieldShell>
              <FieldShell label="Chat number" htmlFor="notify-chat">
                <TextInput id="notify-chat" className="font-mono text-small" placeholder="-1001234567890" value={formChatId} onChange={(e) => setFormChatId(e.target.value)} />
              </FieldShell>
            </>
          ) : formProvider === "whatsapp" ? (
            <>
              <FieldShell label="Phone" htmlFor="notify-phone" hint="With the country code.">
                <TextInput id="notify-phone" type="tel" placeholder="+447700900000" value={formPhone} onChange={(e) => setFormPhone(e.target.value)} />
              </FieldShell>
              <FieldShell label="CallMeBot API key" htmlFor="notify-api-key">
                <TextInput id="notify-api-key" type="password" value={formApiKey} onChange={(e) => setFormApiKey(e.target.value)} />
              </FieldShell>
            </>
          ) : (
            <FieldShell label="Webhook URL" htmlFor="notify-webhook">
              <TextInput id="notify-webhook" type="url" placeholder="https://hooks.example.com/notify" value={formWebhookUrl} onChange={(e) => setFormWebhookUrl(e.target.value)} />
            </FieldShell>
          )}
          <Button kind="ghost" size="sm" onClick={() => setGuideProvider(formProvider)}>
            Setup guide
          </Button>
          <div>
            <p className="mb-1.5 ml-1 font-bold">Events</p>
            <Segmented
              label="Events"
              options={[
                { value: "questions", label: "Questions" },
                { value: "messages", label: "Messages" },
                { value: "both", label: "Both" },
              ]}
              value={formEvents}
              onChange={setFormEvents}
            />
          </div>
          {error ? <Notice kind="bad" title={error} /> : null}
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={deleteConfirm !== null}
        onClose={() => setDeleteConfirm(null)}
        title="Delete delivery channel"
        message="Ujima stops sending to it."
        confirmLabel="Delete"
        danger
        onConfirm={() => (deleteConfirm ? deleteChannel(deleteConfirm) : undefined)}
      />

      <GuideModal provider={guideProvider} onClose={() => setGuideProvider(null)} />
    </>
  );
}

const CODE = "rounded-md bg-fill px-1.5 py-0.5 font-mono text-label break-all";

function GuideModal({ provider, onClose }: { provider: Provider | null; onClose: () => void }) {
  if (!provider) return null;

  const guides: Record<string, { title: string; steps: ReactNode }> = {
    telegram: {
      title: "Telegram setup",
      steps: (
        <ol className="list-decimal space-y-3 pl-5">
          <li><span>Open Telegram and search for <strong>@BotFather</strong></span>
          </li>
          <li><span>Send <code className={CODE}>/newbot</code> and follow the prompts to create a bot</span>
          </li>
          <li><span>Copy the <strong>bot token</strong> BotFather gives you (looks like <code className={CODE}>123456:ABC-DEF1234ghIkl</code>)</span>
          </li>
          <li><span>Start a chat with your bot and send any message</span>
          </li>
          <li><div>
              <p>Visit this URL in your browser (replace YOUR_TOKEN):</p>
              <code className={CODE}>https://api.telegram.org/bot&lt;YOUR_TOKEN&gt;/getUpdates</code>
              <p>Look for <code className={CODE}>&quot;chat&quot;:&#123;&quot;id&quot;:-10012345&#125;</code>: that number is your <strong>chat ID</strong></p>
            </div>
          </li>
        </ol>
      ),
    },
    whatsapp: {
      title: "WhatsApp setup (CallMeBot)",
      steps: (
        <ol className="list-decimal space-y-3 pl-5">
          <li><span>Save the number <strong>+34 644 76 66 43</strong> in your phone contacts</span>
          </li>
          <li><span>Open WhatsApp and send the following message to that number: <code className={CODE}>I allow callmebot to send me messages</code></span>
          </li>
          <li><span>Wait 1 to 2 minutes and you&apos;ll receive a reply with your <strong>API key</strong></span>
          </li>
          <li><span>Enter your phone number (digits only, e.g. <code className={CODE}>1234567890</code>) and the API key in the fields above</span>
          </li>
        </ol>
      ),
    },
    webhook: {
      title: "Webhook setup",
      steps: (
        <ol className="list-decimal space-y-3 pl-5">
          <li><span>Get a webhook URL from your service (Discord, Slack, n8n, Zapier, or any custom endpoint)</span>
          </li>
          <li><div>
              <p>The service will receive a POST request with this JSON body:</p>
              <code className={CODE}>{JSON.stringify({ text: "💬 Sender in #channel:\nMessage content here" }, null, 2)}</code>
            </div>
          </li>
          <li><div>
              <p><strong>Discord:</strong> Open Server Settings, then Integrations → Webhooks → New Webhook</p>
              <p><strong>Slack:</strong> Create an <a href="https://api.slack.com/messaging/webhooks" target="_blank" rel="noopener noreferrer" className="text-accent-ink underline">Incoming Webhook</a> app</p>
            </div>
          </li>
        </ol>
      ),
    },
  };

  const guide = guides[provider];
  return (
    <Modal isOpen onClose={onClose} title={guide.title}>
      <div className="space-y-4">
        {guide.steps}
        <p className="pt-2 text-small text-mute">
          Need help? Visit the{" "}
          <a
            href={provider === "telegram" ? "https://core.telegram.org/bots#6-botfather" : provider === "whatsapp" ? "https://www.callmebot.com/blog/free-api-whatsapp-messages/" : "https://en.wikipedia.org/wiki/Webhook"}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-accent-ink underline"
          >
            {provider} docs <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        </p>
      </div>
    </Modal>
  );
}
