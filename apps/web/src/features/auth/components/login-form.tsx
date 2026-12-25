"use client";

import type { AuthSessionResponse } from "@ujima/api-schema";
import { Check, Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { Select } from "@/components/ui/select";
import { clientFetchJson } from "@/lib/client-api";

interface LoginFormProps {
  organizations: { id: string; name: string }[];
}

export function LoginForm({ organizations }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationId, setOrganizationId] = useState(organizations.length === 1 ? organizations[0]?.id ?? "" : "");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [copied, setCopied] = useState(false);
  const needsChoice = organizations.length > 1;
  const resetCommand = `ujima reset-password --email ${email.trim() || "you@example.com"}`;

  const copyResetCommand = () => {
    void navigator.clipboard?.writeText(resetCommand).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (needsChoice && !organizationId) {
      setError("Choose an organization.");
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
      window.location.replace("/workspace");
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mx-auto w-full max-w-md rounded-[28px] border border-zinc-200 bg-white p-8 shadow-[0_20px_80px_rgba(15,23,42,0.08)] dark:border-zinc-800 dark:bg-zinc-950"
    >
      <h1 className="mt-4 text-3xl font-semibold tracking-[-0.03em] text-zinc-950 dark:text-zinc-50">
        Sign in
      </h1>

      <div className="mt-8 space-y-5">
        {needsChoice ? (
          <label className="block">
            <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Organization</span>
            <Select
              id="login-organization"
              value={organizationId}
              onChange={(event) => setOrganizationId(event.target.value)}
              placeholder="Choose an organization"
              className="mt-2"
              options={organizations.map((organization) => ({
                value: organization.id,
                label: organization.name,
              }))}
            />
          </label>
        ) : organizations.length === 1 ? (
          <p className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            Signing into {organizations[0]?.name}
          </p>
        ) : null}

        <label className="block">
          <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Email</span>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="mt-2 w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-900 outline-none transition focus:border-violet-500 focus:bg-white dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:bg-zinc-950"
            placeholder="owner@example.com"
            required
          />
        </label>

        <label className="block">
          <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">Password</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-2 w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-900 outline-none transition focus:border-violet-500 focus:bg-white dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:bg-zinc-950"
            placeholder="Enter your password"
            required
            minLength={8}
          />
        </label>
      </div>

      {error ? (
        <p className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={isPending}
        className="mt-8 inline-flex w-full items-center justify-center rounded-2xl bg-violet-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? "Signing in..." : "Sign in"}
      </button>

      <details className="group mt-6 text-sm">
        <summary className="cursor-pointer list-none text-center font-medium text-violet-600 transition hover:text-violet-700 dark:text-violet-300 dark:hover:text-violet-200">
          Forgot password?
        </summary>
        <div className="mt-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-zinc-700 dark:text-zinc-300">Reset it from the computer running Ujima:</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded-lg bg-white px-3 py-2 font-mono text-xs text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
              {resetCommand}
            </code>
            <button
              type="button"
              onClick={copyResetCommand}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      </details>
    </form>
  );
}
