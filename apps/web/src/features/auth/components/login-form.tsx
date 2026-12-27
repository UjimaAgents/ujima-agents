"use client";

import type { AuthSessionResponse } from "@ujima/api-schema";
import { useState, useTransition } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Select } from "@/components/ui/select";
import { CopyCommand } from "@/features/system/copy-command";
import { FaceRow } from "@/features/system/face-row";
import { clientFetchJson } from "@/lib/client-api";

interface LoginFormProps {
  destination: string;
  organizations: { id: string; name: string }[];
}

const CHOOSE_ORGANIZATION = "Choose an organization.";

export function LoginForm({ organizations, destination }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationId, setOrganizationId] = useState(organizations.length === 1 ? organizations[0]?.id ?? "" : "");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const resetCommand = `ujima reset-password --email ${email.trim() || "you@example.com"}`;
  const organizationError = error === CHOOSE_ORGANIZATION ? error : undefined;
  // The server's messages start in lower case.
  const passwordError = error && !organizationError ? error[0].toUpperCase() + error.slice(1) : undefined;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (organizations.length > 1 && !organizationId) {
      setError(CHOOSE_ORGANIZATION);
      return;
    }

    startTransition(async () => {
      const body = await clientFetchJson<unknown>("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          organizationId: organizationId || undefined,
        }),
      }, "Unable to sign in right now.").catch((error) => {
        setError(error instanceof Error ? error.message : "Unable to sign in right now.");
        return null;
      });
      if (!body) return;

      const session = body as AuthSessionResponse;
      if (!session?.auth?.authenticated) {
        setError("Signed in without a valid session. Try again.");
        return;
      }

      // Full navigation ensures the session cookie from Set-Cookie is sent on the next request.
      window.location.replace(destination);
    });
  };

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-ground px-4 py-6 text-ink">
      <div className="-mb-0.5">
        <FaceRow state={error ? "waiting" : "idle"} size={64} />
      </div>
      <form onSubmit={handleSubmit} className="relative flex w-full max-w-110 flex-col gap-4.5 rounded-[36px] bg-card px-6 pt-7.5 pb-7 shadow-card sm:px-8">
        <header>
          <h1 className="text-[30px] leading-9 font-black">Welcome back</h1>
          <p className="text-mute">{error ? "Your team waits for you." : "Your team is ready when you are."}</p>
        </header>

        {organizations.length > 0 ? (
          <FieldShell label="Organization" htmlFor="login-organization" error={organizationError}>
            <Select
              id="login-organization"
              ariaLabel="Organization"
              value={organizationId}
              onChange={(event) => setOrganizationId(event.target.value)}
              placeholder="Choose an organization"
              options={organizations.map((organization) => ({ value: organization.id, label: organization.name }))}
            />
          </FieldShell>
        ) : null}

        <FieldShell label="Email" htmlFor="login-email">
          <TextInput
            id="login-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="owner@example.com"
            required
          />
        </FieldShell>

        <FieldShell label="Password" htmlFor="login-password" error={passwordError}>
          <TextInput
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Your password"
            error={Boolean(passwordError)}
            required
            minLength={8}
          />
        </FieldShell>

        <Button type="submit" size="lg" busy={isPending}>
          {isPending ? "Signing in…" : "Sign in"}
        </Button>

        <details className="text-center">
          <summary className="cursor-pointer list-none p-1 font-bold text-accent-ink hover:underline">Forgot your password?</summary>
          <div className="mt-2.5 flex flex-col gap-2 rounded-[20px] bg-fill px-4 py-3.5 text-left">
            <p>Reset it on the computer that runs Ujima:</p>
            <CopyCommand command={resetCommand} />
          </div>
        </details>
      </form>
      <div className="mt-4">
        <ThemeToggle />
      </div>
    </main>
  );
}
