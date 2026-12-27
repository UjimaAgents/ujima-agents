"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clientFetchVoid } from "@/lib/client-api";

export function LogoutButton() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <Button
      kind="card"
      busy={isPending}
      onClick={() => {
        startTransition(async () => {
          await clientFetchVoid("/api/auth/logout", { method: "POST" }, "Unable to sign out.");
          router.replace("/login");
          router.refresh();
        });
      }}
    >
      <LogOut />
      Sign out
    </Button>
  );
}
