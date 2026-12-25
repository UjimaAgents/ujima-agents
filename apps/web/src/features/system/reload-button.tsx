"use client";

import { RefreshCw } from "lucide-react";

export function ReloadButton() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-violet-700"
    >
      <RefreshCw className="h-4 w-4" />
      Reload
    </button>
  );
}
