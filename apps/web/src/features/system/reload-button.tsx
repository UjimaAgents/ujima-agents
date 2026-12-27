"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ReloadButton() {
  return (
    <Button size="lg" onClick={() => window.location.reload()}>
      <RefreshCw aria-hidden="true" />
      Try again
    </Button>
  );
}
