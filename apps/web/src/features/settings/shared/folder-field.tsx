"use client";

import { useState } from "react";
import { Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { clientFetchJson } from "@/lib/client-api";

/** The project folder: typed, or chosen in the folder dialog of this computer. */
export function FolderField({
  id,
  value,
  onChange,
  hint,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string>();

  const pick = async () => {
    setError(undefined);
    setPicking(true);
    try {
      const body = await clientFetchJson<{ path?: string }>(
        "/api/onboarding/pick-workspace-root",
        { method: "POST" },
        "Unable to open folder picker.",
      );
      if (body?.path) onChange(body.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to open folder picker.");
    } finally {
      setPicking(false);
    }
  };

  return (
    <FieldShell label="Project folder" htmlFor={id} hint={hint} error={error}>
      <div className="flex gap-2">
        <TextInput
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="/Users/you/projects/my-project"
          className="min-w-0 flex-1 font-mono text-small"
        />
        <Button kind="soft" size="lg" busy={picking} onClick={() => void pick()}>
          <Folder />
          Choose
        </Button>
      </div>
    </FieldShell>
  );
}
