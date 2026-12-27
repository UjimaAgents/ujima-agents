import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { Button } from "@/components/ui/button";
import { creditUrl } from "@/features/decisions/decision-model";
import { PROVIDER_SETTINGS_HREF } from "@/features/workspace/run-failure";

export function RoutingProblem({ problem }: { problem: string }) {
  const credit = creditUrl(problem);
  return (
    <div className="mt-1 flex max-w-full flex-wrap items-center gap-2 rounded-2xl bg-fill px-3 py-1 text-small">
      <span>
        <strong>Everyone answers this one.</strong> {withSettingsLinks(problem)}
      </span>
      <Button kind="card" size="xs" href={credit ?? PROVIDER_SETTINGS_HREF}>
        {credit ? "Add credit" : "Settings"}
      </Button>
    </div>
  );
}
