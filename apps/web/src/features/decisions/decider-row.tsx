"use client";

import { useState } from "react";
import type { Decider, DecisionModelsResponse } from "@ujima/api-schema";
import { Button } from "@/components/ui/button";
import { Group, Row, Tile } from "@/components/ui/parts";
import { providerLabelFromToken } from "@/features/providers/catalog";
import { settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { jsonRequest } from "@/lib/json-request";
import { MessagesSquare } from "lucide-react";
import { modelTitle, pricePerThousandMessages, type DecidedAgent } from "./decision-model";
import { DecisionModelModal } from "./decision-model-modal";

/** Which model picks the agents that answer a message. Ujima has already chosen one. */
export function DeciderRow({
  orgId,
  agents,
  connected,
  deciding: { decider, models },
  onSaved,
}: {
  orgId: string;
  agents: DecidedAgent[];
  /** Names of the connected providers. */
  connected: string[];
  deciding: DecisionModelsResponse;
  onSaved: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!decider) return null;

  /** The daemon asks the model one question first, so a model that cannot decide is never saved. */
  const save = async (next: Decider) => {
    setBusy(true);
    setError(null);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/policies`,
        jsonRequest("PATCH", { organizationId: orgId, decider: next }),
        "Unable to change this.",
      );
      onSaved();
      setChoosing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change this.");
    } finally {
      setBusy(false);
    }
  };

  const model = models.find(({ id }) => id === decider.model) ?? { id: decider.model };
  const price = pricePerThousandMessages(model);
  return (
    <>
      <Group label="Who answers a message">
        <Row
          leading={<Tile icon={MessagesSquare} />}
          primary={`${modelTitle(model).title} decides who answers`}
          secondary={`${providerLabelFromToken(decider.provider)}${price ? `, about ${price.toLowerCase()} per 1,000 messages` : ""}`}
          actions={
            <Button kind="soft" size="sm" onClick={() => setChoosing(true)}>
              Change
            </Button>
          }
        />
      </Group>
      {choosing ? (
        <DecisionModelModal
          orgId={orgId}
          agents={agents}
          connected={connected}
          current={decider}
          saving={busy}
          error={error}
          onSave={(next) => void save(next)}
          onClose={() => {
            setChoosing(false);
            setError(null);
          }}
        />
      ) : null}
    </>
  );
}
