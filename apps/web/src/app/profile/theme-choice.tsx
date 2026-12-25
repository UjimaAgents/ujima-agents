"use client";

import { useTheme } from "next-themes";
import { Segmented } from "@/components/ui/parts";
import { useIsHydrated } from "@/lib/use-is-hydrated";

export function ThemeChoice() {
  const { resolvedTheme, setTheme } = useTheme();
  const hydrated = useIsHydrated();

  return (
    <div className="flex flex-wrap items-center gap-4 px-1.5">
      <p className="min-w-0 flex-1">
        <strong className="block">Theme</strong>
        <span className="text-sub text-mute">Only on this computer</span>
      </p>
      <Segmented
        label="Theme"
        options={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        value={hydrated ? (resolvedTheme ?? "") : ""}
        onChange={setTheme}
      />
    </div>
  );
}
