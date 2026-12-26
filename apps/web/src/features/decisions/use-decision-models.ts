import { useEffect, useState } from "react";
import type { DecisionModelsResponse } from "@ujima/api-schema";
import { clientFetchJson } from "@/lib/client-api";

/**
 * Who decides now, and the models of `provider` that can, the best choice first. Null until the list is there.
 * The provider is that of the model that decides, unless it is given. Without `orgId` there is no organization yet.
 */
export function useDecisionModels(orgId: string | undefined, provider: string | undefined, version = ""): DecisionModelsResponse | null {
  const query = new URLSearchParams({ ...(orgId && { organizationId: orgId }), ...(provider && { provider }) });
  const url = orgId ? `/api/settings/decision-models?${query}` : provider ? `/api/onboarding/decision-models?${query}` : null;
  const key = `${url} ${version}`;
  const [listing, setListing] = useState<{ key: string; reply: DecisionModelsResponse } | null>(null);
  useEffect(() => {
    if (!url) return;
    let current = true;
    clientFetchJson<DecisionModelsResponse>(url, undefined, "Unable to read the list of models.")
      .catch(() => ({ models: [] }))
      .then((reply) => current && setListing({ key, reply }));
    return () => {
      current = false;
    };
  }, [url, key]);
  return listing?.key === key ? listing.reply : null;
}
