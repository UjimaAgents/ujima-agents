"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { useIsHydrated } from "@/lib/use-is-hydrated";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useIsHydrated();
  const isDark = mounted && resolvedTheme === "dark";

  return (
    <Button kind="soft" size="sm" aria-label="Toggle theme" onClick={() => setTheme(isDark ? "light" : "dark")}>
      {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
      {mounted ? (isDark ? "Light" : "Dark") : "Theme"}
    </Button>
  );
}
