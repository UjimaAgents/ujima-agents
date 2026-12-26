"use client";

import { useEffect } from "react";
import { Logo } from "@/components/ui/agent-face";
import { OPENROUTER_TAB } from "./openrouter-sign-in";

/** Hands the code to the tab that started the sign-in, and closes this one. */
export function OpenRouterReturn({ code }: { code?: string }) {
  useEffect(() => {
    // The code must not stay in the address bar.
    history.replaceState(null, "", location.pathname);
    const tab = new BroadcastChannel(OPENROUTER_TAB);
    tab.postMessage({ code });
    tab.close();
    window.close();
  }, [code]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-ground p-6 text-center text-ink">
      <Logo size={48} />
      <h1 className="text-title">{code ? "You are signed in to OpenRouter" : "OpenRouter did not give access"}</h1>
      <p className="text-mute">You can close this tab and go back to Ujima.</p>
    </main>
  );
}
