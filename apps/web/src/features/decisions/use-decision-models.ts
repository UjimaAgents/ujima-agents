import { useEffect, useState } from "react";
import type { DiscoverModelsResponse } from "@ujima/api-schema";
import type { DiscoveredModel } from "@ujima/shared/browser";
import { settingsFetch } from "@/features/settings/shared/settings-api";

/** The models of a provider that can decide, the best choice first. Null until the list is there. */
export function useDecisionModels(orgId: string, provider: string | undefined): DiscoveredModel[] | null {
  const [listing, setListing] = useState<{ provider: string; models: DiscoveredModel[] } | null>(null);
  useEffect(() => {
    if (!provider) return;
    let current = true;
    settingsFetch<DiscoverModelsResponse>(
      `/api/settings/decision-models?${new URLSearchParams({ organizationId: orgId, provider })}`,
      undefined,
      "Unable to read the list of models.",
    )
      .catch(() => ({ models: [] }))
      .then(({ models }) => current && setListing({ provider, models }));
    return () => {
      current = false;
    };
  }, [orgId, provider]);
  return listing?.provider === provider ? listing!.models : null;
}
